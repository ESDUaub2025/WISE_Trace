// Receiving into the inventory (Dec 2026): everything production uses arrives here first. Each delivery records its
// supplier, the supplier's lot number, its expiry date and price, and a short inspection. Every box ticked accepts it
// into stock; a box left unticked records it as rejected, with what was wrong, and it never reaches production.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Check, Plus, X } from 'lucide-react';
import { saveAction, type Snapshot } from '../lib/data';
import type { Identity } from '../lib/domain';
import { parseTypedNumber } from '../lib/format';
import {
  currencies,
  deliveryAccepted,
  inspectionItems,
  itemKeyOf,
  itemName,
  materialCatalogue,
  materialReceipt,
  materialStock,
  type Currency,
  type MaterialItem,
  type MaterialKind,
} from '../lib/materials';
import { saveFileRegistry } from '../testing/file-backend';
import { useText } from '../simple/text';
import { useWorkerText } from './copy';
import { materialIcon } from './materialIcons';
import { unitText } from './model';

/** Suppliers of ingredients and packing, kept apart from the dairies that send whey. */
export const materialSuppliers = (suppliers: Snapshot['suppliers']) =>
  suppliers.filter((s) => s.type === 'materials' && s.status !== 'suspended');

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Beirut' }).format(new Date());
const currencyKey = 'wise-currency';

export function ReceiveItems({
  data,
  identity,
  refresh,
  returnTo,
  initialItem,
}: {
  data: Snapshot;
  identity: Identity;
  refresh: () => Promise<Snapshot | undefined>;
  returnTo?: string;
  initialItem?: string;
}) {
  const { w, arabic } = useWorkerText();
  const { error: errorText } = useText();
  const navigate = useNavigate();
  const stock = materialStock(data.lots, data.config);
  const suppliers = materialSuppliers(data.suppliers);
  const [chosen, setChosen] = useState<string | undefined>(initialItem ?? undefined);
  const [otherName, setOtherName] = useState('');
  const [otherKind, setOtherKind] = useState<MaterialKind>('ingredient');
  const [otherUnit, setOtherUnit] = useState<'kg' | 'L'>('kg');
  const [quantity, setQuantity] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [newSupplier, setNewSupplier] = useState<string | null>(null);
  const [supplierLot, setSupplierLot] = useState('');
  const [expiry, setExpiry] = useState('');
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState<Currency>(() =>
    localStorage.getItem(currencyKey) === 'LBP' ? 'LBP' : 'USD',
  );
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [added, setAdded] = useState('');
  const saving = useRef<{ supplier?: string; receipt?: string }>({});
  const amountBox = useRef<HTMLInputElement>(null);

  const picked = stock.find((s) => s.item.key === chosen)?.item;
  const item: MaterialItem | undefined = useMemo(() => {
    if (picked) return picked;
    if (chosen !== 'other' || !otherName.trim()) return undefined;
    const name = otherName.trim();
    const known = materialCatalogue(data.lots, data.config).find((i) =>
      [i.name.en, i.name.ar].some((n) => n.trim().toLocaleLowerCase() === name.toLocaleLowerCase()),
    );
    return (
      known ?? {
        key: `name:${name.toLocaleLowerCase()}`,
        name: { en: name, ar: name },
        kind: otherKind,
        unit: otherKind === 'ingredient' ? otherUnit : 'unit',
        usual: false,
      }
    );
  }, [picked, chosen, otherName, otherKind, otherUnit, data.lots, data.config]);
  const kind: MaterialKind = item?.kind ?? (chosen === 'other' ? otherKind : 'ingredient');
  const checks = inspectionItems[kind];
  const allTicked = deliveryAccepted(kind, ticks);
  const amount = parseTypedNumber(quantity);
  const paid = price.trim() === '' ? undefined : parseTypedNumber(price);
  const expiryNeeded = kind === 'ingredient';
  const pastExpiry = !!expiry && expiry < today();
  const supplierReady = newSupplier !== null ? newSupplier.trim().length >= 2 : !!supplierId;
  const accept = allTicked && !pastExpiry;
  // Until a box is ticked or a past date typed, the delivery is not being rejected: it is just not checked yet.
  const rejecting = !accept && (pastExpiry || Object.keys(ticks).length > 0);
  const ready =
    !!item &&
    amount !== undefined &&
    amount > 0 &&
    supplierReady &&
    (!expiryNeeded || !!expiry) &&
    paid !== undefined &&
    Number.isFinite(paid) &&
    paid >= 0 &&
    (accept || (rejecting && reason.trim().length >= 3));

  // The supplier this item came from last time is chosen to start with.
  useEffect(() => {
    if (!item) return;
    const last = data.lots
      .filter((l) => l.supplier_id && itemKeyOf(l) === item.key)
      .sort((a, b) => b.observed_at.localeCompare(a.observed_at))[0]?.supplier_id;
    setSupplierId(
      (current) =>
        current || (suppliers.some((s) => s.id === last) ? last! : suppliers.length === 1 ? suppliers[0].id : ''),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when another item is chosen
  }, [item?.key]);

  // Tapping an item goes straight to typing how much: the box is below the list, so bring it into view.
  useEffect(() => {
    if (!chosen) return;
    const box = chosen === 'other' ? document.querySelector<HTMLInputElement>('.m-other input') : amountBox.current;
    box?.focus({ preventScroll: true });
    box?.scrollIntoView({ block: 'center' });
  }, [chosen]);

  function pick(key: string) {
    setChosen(key);
    setError('');
    setAdded('');
    setTicks({});
    setReason('');
    setExpiry('');
    setSupplierLot('');
    setQuantity('');
    setPrice('');
    saving.current = {};
  }

  async function save() {
    if (!item || !ready) return;
    setBusy(true);
    setError('');
    try {
      let supplier = supplierId;
      if (newSupplier !== null) {
        const name = newSupplier.trim();
        const existing = data.suppliers.find((s) => s.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase());
        if (existing) supplier = existing.id;
        else {
          saving.current.supplier ??= crypto.randomUUID();
          supplier = saving.current.supplier;
          await saveFileRegistry('supplier', supplier, {
            name,
            type: 'materials',
            status: 'approved',
            declarations: {},
          });
        }
      }
      localStorage.setItem(currencyKey, currency);
      saving.current.receipt ??= await saveAction(
        identity,
        data.config,
        'receipt',
        materialReceipt(item, amount!, {
          supplierId: supplier,
          supplierLot,
          expiryDate: expiry || undefined,
          price: paid,
          currency,
          checklist: ticks,
          // An expired delivery is never accepted, whatever was ticked.
          expired: pastExpiry,
          reason: accept ? undefined : reason,
        }),
      );
      const result = await refresh();
      if (!result?.lots.some((l) => l.id === saving.current.receipt)) throw new Error('serverUnreachable');
      if (returnTo) {
        void navigate(returnTo, { replace: true });
        return;
      }
      const what = `${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(amount!)} ${unitText(item.unit, arabic, w('pieces'))} ${itemName(item, arabic)}`;
      // Several things often arrive together: stay here, ready for the next one.
      setAdded(w(accept ? 'itemAdded' : 'itemRejected', { value: what }));
      setNewSupplier(null);
      setChosen(undefined);
      setOtherName('');
      setTicks({});
      setReason('');
      saving.current = {};
    } catch (e) {
      setError(errorText(e instanceof Error ? e.message : 'error'));
    } finally {
      setBusy(false);
    }
  }

  const amountText = (value: number, unit: string) =>
    `${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(value)} ${unitText(unit, arabic, w('pieces'))}`;

  return (
    <main className="w-main w-narrow">
      <button className="w-back" onClick={() => void navigate(returnTo ?? '/stock')}>
        <ArrowLeft className="s-flip" size={20} />
        {w('stockTab')}
      </button>
      <h1>{w('receiveItems')}</h1>
      <p className="w-subtitle">{w('receiveItemsNote')}</p>
      {added && (
        <p className="b-saved-note" role="status">
          <Check size={18} aria-hidden="true" />
          {added}
        </p>
      )}
      <form
        className="w-card w-form m-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h2>{w('tapWhatArrived')}</h2>
        {(['ingredient', 'packing'] as const).map((group) => {
          const items = stock.filter((s) => (group === 'ingredient') === (s.item.kind === 'ingredient'));
          return (
            <fieldset key={group} className="m-group">
              <legend>{w(group === 'ingredient' ? 'ingredientsGroup' : 'packingGroup')}</legend>
              <div className="m-items">
                {items.map(({ item: option, available }) => {
                  const Icon = materialIcon(option);
                  return (
                    <button
                      key={option.key}
                      type="button"
                      className="m-item"
                      aria-pressed={chosen === option.key}
                      onClick={() => pick(option.key)}
                    >
                      <span className={`m-item-icon m-${option.kind}`} aria-hidden="true">
                        <Icon size={22} />
                      </span>
                      <span className="m-item-text">
                        <b>{itemName(option, arabic)}</b>
                        <small>
                          {available > 0
                            ? w('inStockAmount', { value: amountText(available, option.unit) })
                            : w('noneInStock')}
                        </small>
                      </span>
                      {chosen === option.key && <Check className="m-item-tick" size={18} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          );
        })}
        <button
          type="button"
          className="m-item m-item-other"
          aria-pressed={chosen === 'other'}
          onClick={() => pick('other')}
        >
          <span className="m-item-icon" aria-hidden="true">
            <Plus size={22} />
          </span>
          <span className="m-item-text">
            <b>{w('somethingElse')}</b>
          </span>
        </button>
        {chosen === 'other' && (
          <div className="m-other">
            <label>
              {w('newItemName')}
              <input
                value={otherName}
                onChange={(e) => setOtherName(e.target.value)}
                maxLength={100}
                autoComplete="off"
                dir="auto"
              />
            </label>
            <fieldset className="m-kinds">
              <legend>{w('whatIsIt')}</legend>
              {(['ingredient', 'container', 'supply'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={otherKind === option}
                  onClick={() => {
                    setOtherKind(option);
                    setTicks({});
                  }}
                >
                  {w(
                    option === 'ingredient'
                      ? 'kindIngredient'
                      : option === 'container'
                        ? 'kindContainer'
                        : 'kindSupply',
                  )}
                </button>
              ))}
            </fieldset>
            {otherKind === 'ingredient' && (
              <label>
                {w('unit')}
                <select value={otherUnit} onChange={(event) => setOtherUnit(event.target.value as 'kg' | 'L')}>
                  <option value="kg">{unitText('kg', arabic, '')}</option>
                  <option value="L">{unitText('L', arabic, '')}</option>
                </select>
              </label>
            )}
          </div>
        )}
        {(picked || chosen === 'other') && (
          <>
            <label className="m-amount">
              {w('howMuchArrived')}
              <span className="m-amount-field">
                <input
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  type="text"
                  inputMode="decimal"
                  dir="ltr"
                  autoComplete="off"
                  ref={amountBox}
                />
                <span>{unitText(item?.unit ?? (kind === 'ingredient' ? otherUnit : 'unit'), arabic, w('pieces'))}</span>
              </span>
            </label>

            <fieldset className="m-group r-suppliers">
              <legend>{w('fromSupplier')}</legend>
              <div className="b-chips">
                {suppliers.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-pressed={newSupplier === null && supplierId === s.id}
                    onClick={() => {
                      setNewSupplier(null);
                      setSupplierId(s.id);
                    }}
                  >
                    {s.name}
                  </button>
                ))}
                <button type="button" aria-pressed={newSupplier !== null} onClick={() => setNewSupplier('')}>
                  <Plus size={16} aria-hidden="true" />
                  {w('newSupplier')}
                </button>
              </div>
              {newSupplier !== null && (
                <label>
                  {w('supplierName')}
                  <input
                    value={newSupplier}
                    onChange={(e) => setNewSupplier(e.target.value)}
                    maxLength={100}
                    autoComplete="off"
                    dir="auto"
                  />
                </label>
              )}
            </fieldset>

            <div className="w-form-row">
              <label>
                {expiryNeeded ? w('expiryDate') : w('expiryIfAny')}
                <input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} dir="ltr" />
              </label>
              <label>
                {w('supplierLotNumber')}
                <input
                  value={supplierLot}
                  onChange={(e) => setSupplierLot(e.target.value)}
                  maxLength={60}
                  autoComplete="off"
                  dir="ltr"
                />
              </label>
            </div>
            {pastExpiry && (
              <p className="w-error" role="alert">
                {w('pastExpiry')}
              </p>
            )}

            <div className="r-price">
              <label>
                {w('pricePaid')}
                <input
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  type="text"
                  inputMode="decimal"
                  dir="ltr"
                  autoComplete="off"
                />
              </label>
              <div className="b-chips" role="radiogroup" aria-label={w('currency')}>
                {currencies.map((c) => (
                  <button
                    key={c}
                    type="button"
                    role="radio"
                    aria-checked={currency === c}
                    onClick={() => setCurrency(c)}
                  >
                    {c === 'USD' ? '$ USD' : 'ل.ل LBP'}
                  </button>
                ))}
              </div>
              <small className="b-meta">{w('pricePaidNote')}</small>
            </div>

            <fieldset className="m-group">
              <legend>{w('inspection')}</legend>
              <div className="b-ticks">
                {checks.map((check) => (
                  <label key={check.key} className="s-toggle">
                    <input
                      type="checkbox"
                      checked={!!ticks[check.key]}
                      onChange={(e) => setTicks((c) => ({ ...c, [check.key]: e.target.checked }))}
                    />
                    <span>{arabic ? check.label.ar : check.label.en}</span>
                  </label>
                ))}
              </div>
              {!allTicked && (
                <button
                  type="button"
                  className="w-secondary"
                  onClick={() => setTicks(Object.fromEntries(checks.map((c) => [c.key, true])))}
                >
                  <Check size={20} />
                  {w('allOkShort')}
                </button>
              )}
            </fieldset>
            {rejecting && (
              <label className="w-field">
                {w('whatWasWrong')}
                <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
              </label>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="w-error">
            {error}
          </p>
        )}
        {(picked || chosen === 'other') && (
          <button className={rejecting ? 'w-secondary r-reject' : 'w-primary'} disabled={busy || !ready}>
            {rejecting ? <X size={20} /> : <Check size={20} />}
            {busy ? w('saving') : w(rejecting ? 'rejectDelivery' : 'acceptDelivery')}
          </button>
        )}
      </form>
    </main>
  );
}
