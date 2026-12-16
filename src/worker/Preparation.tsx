import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Check, Plus } from 'lucide-react';
import { itemName, materialReceipt, materialStock, type MaterialItem, type MaterialKind } from '../lib/materials';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { saveAction, type Snapshot } from '../lib/data';
import type { Identity } from '../lib/domain';
import { saveFileRegistry } from '../testing/file-backend';
import { useText } from '../simple/text';
import { useWorkerText } from './copy';
import { parseTypedNumber } from '../lib/format';
import { materialIcon } from './materialIcons';
import { unitText } from './model';

export function Preparation({
  data,
  identity,
  refresh,
}: {
  data: Snapshot;
  identity: Identity;
  refresh: () => Promise<Snapshot | undefined>;
}) {
  const { w, arabic } = useWorkerText();
  const { error: errorText } = useText();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const section = params.get('section');
  const destination = params.get('return');
  // Only return to an internal worker task, never a URL supplied by an external query string.
  const returnTo =
    destination && /^\/(task\/|batch\/|stock$|receive(\?|$))/.test(destination) ? destination : undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const onlyIngredients = params.get('kind') === 'ingredient';
  const stock = materialStock(data.lots, data.config).filter((s) => !onlyIngredients || s.item.kind === 'ingredient');
  // The item tapped in the list, or 'other' for something not in it yet.
  const [chosen, setChosen] = useState<string | undefined>(params.get('item') ?? undefined);
  const [otherKind, setOtherKind] = useState<MaterialKind>(onlyIngredients ? 'ingredient' : 'container');
  const [otherUnit, setOtherUnit] = useState<'kg' | 'L'>('kg');
  const [added, setAdded] = useState('');
  const supplierId = useRef(crypto.randomUUID());
  const materialId = useRef<string | null>(null);
  const picked = stock.find((s) => s.item.key === chosen)?.item;
  // Tapping an item goes straight to typing how much: the box is below the list, so bring it into view.
  const typing = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!chosen) return;
    const box = chosen === 'other' ? document.querySelector<HTMLInputElement>('.m-other input') : typing.current;
    box?.focus({ preventScroll: true });
    box?.scrollIntoView({ block: 'center' });
  }, [chosen]);
  const choose = (value: string) => {
    setSaved(false);
    setError('');
    setAdded('');
    setParams({ section: value, ...(returnTo ? { return: returnTo } : {}) }, { replace: true });
  };
  const pick = (key: string) => {
    setChosen(key);
    setError('');
    setAdded('');
    materialId.current = null;
  };
  const amountText = (value: number, unit: string) =>
    `${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(value)} ${unitText(unit, arabic, w('pieces'))}`;
  /** What the "something else" form describes: a usual item typed by name, or a new one. */
  function described(name: string): MaterialItem {
    const known = stock.find((s) =>
      [s.item.name.en, s.item.name.ar].some((n) => n.trim().toLocaleLowerCase() === name.toLocaleLowerCase()),
    );
    if (known) return known.item;
    const unit = otherKind === 'ingredient' ? otherUnit : 'unit';
    return {
      key: `name:${name.toLocaleLowerCase()}`,
      name: { en: name, ar: name },
      kind: otherKind,
      unit,
      usual: false,
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name') ?? '').trim();
    setBusy(true);
    setError('');
    let item: MaterialItem | undefined;
    let quantity = 0;
    try {
      if (section === 'supplier' ? !name : !picked && !name) throw new Error('positive_quantity');
      if (section === 'supplier') {
        if (
          data.suppliers.some(
            (s) => s.id !== supplierId.current && s.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase(),
          )
        ) {
          setError(w('supplierExists'));
          return;
        }
        await saveFileRegistry('supplier', supplierId.current, {
          name,
          type: 'dairy',
          status: 'approved',
          declarations: {},
        });
      } else {
        quantity = parseTypedNumber(String(form.get('quantity') ?? '')) ?? NaN;
        if (!Number.isFinite(quantity) || quantity <= 0) {
          setError(w('invalid'));
          return;
        }
        item = picked ?? described(name);
        if (!materialId.current)
          materialId.current = await saveAction(identity, data.config, 'receipt', materialReceipt(item, quantity));
      }
      const result = await refresh();
      const visible =
        section === 'supplier'
          ? result?.suppliers.some((s) => s.id === supplierId.current)
          : result?.lots.some((l) => l.id === materialId.current);
      if (!visible) throw new Error('serverUnreachable');
      if (returnTo) void navigate(returnTo, { replace: true });
      else if (section === 'supplier') setSaved(true);
      else {
        // Several things often arrive together: stay on the list, ready for the next one.
        setAdded(w('itemAdded').replace('{{value}}', `${amountText(quantity, item!.unit)} ${itemName(item!, arabic)}`));
        setChosen(undefined);
        materialId.current = null;
      }
    } catch (e) {
      setError(errorText(e instanceof Error ? e.message : 'error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="w-main w-narrow">
      <button className="w-back" onClick={() => void navigate(returnTo ?? '/help')}>
        <ArrowLeft size={20} />
        {w('back')}
      </button>
      <h1>{section === 'materials' ? w('recordMaterials') : w('prepare')}</h1>
      <p className="w-subtitle">{section === 'materials' ? w('materialsNote') : w('prepareNote')}</p>
      <div className="w-tabs" aria-label={w('prepare')}>
        <button aria-pressed={section === 'supplier'} onClick={() => choose('supplier')}>
          {w('suppliers')}
        </button>
        <button aria-pressed={section === 'materials'} onClick={() => choose('materials')}>
          {w('materials')}
        </button>
      </div>
      {section === 'materials' ? (
        <form className="w-card w-form m-form" onSubmit={(event) => void submit(event)} key={section}>
          <h2>{w('tapWhatArrived')}</h2>
          {(['ingredient', 'packing'] as const).map((group) => {
            const items = stock.filter((s) => (group === 'ingredient') === (s.item.kind === 'ingredient'));
            if (!items.length) return null;
            return (
              <fieldset key={group} className="m-group">
                <legend>{w(group === 'ingredient' ? 'ingredientsGroup' : 'packingGroup')}</legend>
                <div className="m-items">
                  {items.map(({ item, available }) => {
                    const Icon = materialIcon(item);
                    return (
                      <button
                        key={item.key}
                        type="button"
                        className="m-item"
                        aria-pressed={chosen === item.key}
                        onClick={() => pick(item.key)}
                      >
                        <span className={`m-item-icon m-${item.kind}`} aria-hidden="true">
                          <Icon size={22} />
                        </span>
                        <span className="m-item-text">
                          <b>{itemName(item, arabic)}</b>
                          <small>
                            {available > 0
                              ? w('inStockAmount').replace('{{value}}', amountText(available, item.unit))
                              : w('noneInStock')}
                          </small>
                        </span>
                        {chosen === item.key && <Check className="m-item-tick" size={18} aria-hidden="true" />}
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
                <input name="name" required maxLength={100} autoComplete="off" dir="auto" />
              </label>
              <fieldset className="m-kinds">
                <legend>{w('whatIsIt')}</legend>
                {(onlyIngredients ? (['ingredient'] as const) : (['ingredient', 'container', 'supply'] as const)).map(
                  (kind) => (
                    <button
                      key={kind}
                      type="button"
                      aria-pressed={otherKind === kind}
                      onClick={() => setOtherKind(kind)}
                    >
                      {w(
                        kind === 'ingredient'
                          ? 'kindIngredient'
                          : kind === 'container'
                            ? 'kindContainer'
                            : 'kindSupply',
                      )}
                    </button>
                  ),
                )}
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
            <label className="m-amount">
              {w('howMuchArrived')}
              <span className="m-amount-field">
                <input
                  name="quantity"
                  required
                  type="text"
                  inputMode="decimal"
                  dir="ltr"
                  autoComplete="off"
                  ref={typing}
                />
                <span>
                  {unitText(picked?.unit ?? (otherKind === 'ingredient' ? otherUnit : 'unit'), arabic, w('pieces'))}
                </span>
              </span>
            </label>
          )}
          {added && (
            <p className="b-saved-note" role="status">
              <Check size={18} aria-hidden="true" />
              {added}
            </p>
          )}
          {error && (
            <p role="alert" className="w-error">
              {error}
            </p>
          )}
          {(picked || chosen === 'other') && (
            <button className="w-primary" disabled={busy}>
              <Plus size={20} />
              {busy ? w('saving') : returnTo ? w('returnTask') : w('save')}
            </button>
          )}
        </form>
      ) : saved ? (
        <section className="w-card w-empty" role="status">
          <Check size={36} />
          <h2>{w('saved')}</h2>
          <button
            className="w-primary"
            onClick={() => {
              supplierId.current = crypto.randomUUID();
              setSaved(false);
            }}
          >
            {w('addSupplier')}
          </button>
          <button className="w-secondary" onClick={() => void navigate('/today')}>
            {w('home')}
          </button>
        </section>
      ) : (
        <form className="w-card w-form" onSubmit={(event) => void submit(event)} key={section}>
          <h2>{w('addSupplier')}</h2>
          <label>
            {w('supplierName')}
            <input name="name" required maxLength={100} autoComplete="off" dir="auto" />
          </label>
          {error && (
            <p role="alert" className="w-error">
              {error}
            </p>
          )}
          <button className="w-primary w-sticky-save" disabled={busy}>
            <Plus size={20} />
            {busy ? w('saving') : returnTo ? w('returnTask') : w('save')}
          </button>
        </form>
      )}
      {section === 'supplier' && (
        <section className="w-section">
          <h2>{w('suppliers')}</h2>
          {data.suppliers.length ? (
            <ul className="w-plain-list">
              {data.suppliers.map((s) => (
                <li key={s.id}>{s.name}</li>
              ))}
            </ul>
          ) : (
            <p>{w('noSupplier')}</p>
          )}
        </section>
      )}
    </main>
  );
}
