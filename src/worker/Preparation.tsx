// Setting up: the suppliers list, and receiving items into the inventory (ReceiveItems).
import { useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Check, Plus } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { Snapshot } from '../lib/data';
import type { Identity } from '../lib/domain';
import { saveFileRegistry } from '../testing/file-backend';
import { useText } from '../simple/text';
import { useWorkerText } from './copy';
import { ReceiveItems } from './ReceiveItems';

export function Preparation({
  data,
  identity,
  refresh,
}: {
  data: Snapshot;
  identity: Identity;
  refresh: () => Promise<Snapshot | undefined>;
}) {
  const { w } = useWorkerText();
  const { error: errorText } = useText();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const section = params.get('section');
  const destination = params.get('return');
  // Only return to an internal worker page, never a URL supplied by an external query string.
  const returnTo =
    destination && /^\/(task\/|batch\/|stock$|receive(\?|$))/.test(destination) ? destination : undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const supplierId = useRef(crypto.randomUUID());

  if (section === 'materials')
    return (
      <ReceiveItems
        data={data}
        identity={identity}
        refresh={refresh}
        returnTo={returnTo}
        initialItem={params.get('item') ?? undefined}
      />
    );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    setBusy(true);
    setError('');
    try {
      if (!name) throw new Error('positive_quantity');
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
      const result = await refresh();
      if (!result?.suppliers.some((s) => s.id === supplierId.current)) throw new Error('serverUnreachable');
      if (returnTo) void navigate(returnTo, { replace: true });
      else setSaved(true);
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
      <h1>{w('prepare')}</h1>
      <p className="w-subtitle">{w('prepareNote')}</p>
      <div className="w-tabs" aria-label={w('prepare')}>
        <button aria-pressed onClick={() => setParams({ section: 'supplier' }, { replace: true })}>
          {w('suppliers')}
        </button>
        <button aria-pressed={false} onClick={() => void navigate('/prepare?section=materials')}>
          {w('materials')}
        </button>
      </div>
      {saved ? (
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
        <form className="w-card w-form" onSubmit={(event) => void submit(event)}>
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
    </main>
  );
}
