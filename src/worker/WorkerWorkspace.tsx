import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleHelp,
  ClipboardList,
  CookingPot,
  BellRing,
  Hand,
  Home,
  Languages,
  Milk,
  Thermometer,
  Package,
  Plus,
  Search,
  TriangleAlert,
  UserRound,
} from 'lucide-react';
import { useIdentity, useSession } from '../session/SessionProvider';
import { useWorkspaceData } from '../app/WorkspaceData';
import { ConnectionStatus } from '../app/ConnectionStatus';
import { useSyncStatus } from '../app/use-status';
import { Sheet } from '../components/ui/sheet';
import { SimpleContext } from '../simple/context';
import { mergeSettings, defaultSettings } from '../simple/settings';
import { Receive } from '../simple/receive';
import { Check as RecordCheck, MoveStage, StartBatch } from '../simple/production';
import { Pack } from '../simple/sales';
import { resolveJob, type Job } from '../simple/jobs';
import type { PipelineProps } from '../simple/flow';
import type { Snapshot } from '../lib/data';
import type { Lot } from '../lib/domain';
import { useText } from '../simple/text';
import { Preparation } from './Preparation';
import { CloseLot } from './CloseLot';
import { PendingChanges } from './PendingChanges';
import { db, discardConflict } from '../offline/db';
import { clearWorkerDraft } from './drafts';
import { Problem, StopBatch, TestReview, WorkDetail } from './WorkDetail';
import { ReceivePage, WheyOutcome } from './ReceivePage';
import { StockPage } from './StockPage';
import { Stickers } from './Stickers';
import { BatchPage } from './batch/BatchPage';
import { dueToday, phaseSummaries } from './batch/phases';
import { useWorkerText } from './copy';
import { dateText, jobWord, lotStatus, nextJob, taskPath, waitingOnTime } from './model';
import '../simple/simple.css';
import { StatusChip, fixableProblems, phaseIcon, problemOf, statusOf, useWorkerNames } from './status';
import './worker.css';

const settings = mergeSettings(defaultSettings, {
  hints: false,
  showCodes: false,
  style: 'cards',
  allowLocalOverrides: false,
  decideAfterReceive: false,
  batch: { wheyAmount: 'ask', ingredients: 'every_time' },
  questions: {
    receive: [
      { key: 'quantity', memory: 'every_time' },
      { key: 'hours_since_made', memory: 'every_time', default: undefined },
    ],
  },
});
const pipelines = {
  receive: Receive,
  batch: StartBatch,
  check: RecordCheck,
  stage: MoveStage,
  pack: Pack,
  close: CloseLot,
};

/** The only workspace shipped to the public file-backed testing application. */
export default function WorkerWorkspace() {
  const { data, error, refresh, pauseBackground } = useWorkspaceData();
  const identity = useIdentity();
  const session = useSession();
  const { waiting, conflicts } = useSyncStatus();
  const { w, arabic, i18n } = useWorkerText();
  const { error: errorText } = useText();
  const navigate = useNavigate();
  const location = useLocation();
  const [account, setAccount] = useState(false);
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const segments = location.pathname.split('/').filter(Boolean);
  const screen = segments[0] ?? 'today';
  // Screens whose answers are lost on leaving: leaving them asks first.
  const inTask = ['task', 'review', 'problem', 'stop', 'receive'].includes(screen);
  // (task/add/<batch> adds whey or ingredients to a batch under way)
  // Pages with forms on them: background refreshes wait, so nothing moves while someone is typing.
  const editing = inTask || ['prepare', 'receive', 'batch', 'whey'].includes(screen);

  useEffect(() => {
    pauseBackground(editing);
    return () => pauseBackground(false);
  }, [editing, pauseBackground]);

  useEffect(() => {
    // Start each screen at the very top, so the connection indicator and account button stay in view.
    window.scrollTo(0, 0);
    const timer = setTimeout(() => {
      const heading = mainRef.current?.querySelector<HTMLElement>('h1');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [location.pathname]);

  useEffect(() => {
    // The one-question-per-screen receive, decision and start-batch jobs now live on their own pages.
    const [, pipeline, id] = location.pathname.split('/').filter(Boolean);
    const moved =
      screen === 'task'
        ? // Nothing is added to a batch under way any more (Dec 2026): the old link opens the batch.
          pipeline === 'add' && id
          ? `/batch/${id}`
          : pipeline === 'receive'
            ? '/receive'
            : pipeline === 'decide' && id
              ? `/whey/${id}`
              : pipeline === 'batch' && !id
                ? '/batch/new'
                : ['check', 'stage', 'pack'].includes(pipeline) && id
                  ? `/batch/${id}`
                  : // Sales are left out for now (lead, D5): jars leave stock on the Stock page.
                    pipeline === 'sell'
                    ? `/stock${id ? `?lot=${id}` : ''}`
                    : undefined
        : undefined;
    if (moved) {
      void navigate(moved, { replace: true });
      return;
    }
    const supported = [
      ...['today', 'work', 'help', 'prepare', 'task', 'review', 'problem', 'stop'],
      ...['receive', 'batch', 'whey', 'stock', 'stickers'],
    ];
    if (!supported.includes(screen))
      void navigate(screen === 'inventory' ? '/stock' : screen === 'batches' ? '/work' : '/today', { replace: true });
  }, [screen, location.pathname, navigate]);

  const go = (path: string) => {
    if (inTask && !document.querySelector('.s-done, [data-saved]')) setLeaveTo(path);
    else void navigate(path);
  };
  // Every job opened from a "Next" button starts fresh, even when it is the same screen as the finished one
  // (finishing Mixing leads to "Finished Mixing?" on the same address). Without a new run number the screen kept
  // showing "Saved" and the button appeared to do nothing.
  const [run, setRun] = useState(0);
  const open = (job: Job) => {
    setRun((n) => n + 1);
    void navigate(taskPath(data ? resolveJob(data, job, new Date()) : job));
  };
  const home = () => go('/today');
  const completed = () => void navigate('/today');
  /**
   * After a save: send it, and report only what happened to that record.
   * A record the shared workspace refused is removed again and its reason shown on the form, so the person
   * corrects it there. An older refused record never makes a new, accepted save look like a failure.
   */
  const refreshSaved = async (savedId?: string) => {
    const result = await refresh();
    const entry = savedId ? await db.outbox.get(savedId) : undefined;
    if (entry?.status === 'conflict') {
      await discardConflict(entry.id, identity.id);
      await refresh();
      throw new Error(entry.error ?? 'fileConflict');
    }
    if (!result) throw new Error('serverUnreachable');
    clearWorkerDraft(identity.id);
    return result;
  };
  // Setup opened from inside a job returns to the same question of that job.
  const prepare = (section: 'supplier' | 'materials' | 'ingredients') =>
    void navigate(
      `/prepare?section=${section === 'supplier' ? 'supplier' : 'materials'}${section === 'ingredients' ? '&kind=ingredient' : ''}&return=${encodeURIComponent(location.pathname + location.search)}`,
    );
  const lotId = screen === 'task' ? segments[2] : segments[1];
  const lot = data?.lots.find((l) => l.id === lotId);
  const dueCount = data ? dueToday(data).length : 0;
  const context = useMemo(() => ({ settings, identity, data }), [identity, data]);

  let content;
  if (!data)
    content = (
      <main className="w-main w-empty">
        <h1>{error ? errorText(error.message) : arabic ? 'جارٍ تحميل عملك…' : 'Loading your work…'}</h1>
        {error && (
          <button className="w-primary" onClick={() => void refresh()}>
            {w('retry')}
          </button>
        )}
      </main>
    );
  else if (screen === 'receive')
    content = (
      <ReceivePage
        key={location.search}
        data={data}
        identity={identity}
        refresh={refreshSaved}
        returnTo={new URLSearchParams(location.search).get('return')}
      />
    );
  else if (screen === 'whey')
    content =
      lot && lot.type === 'whey' ? (
        <WheyOutcome key={lot.id} data={data} identity={identity} refresh={refreshSaved} lot={lot} />
      ) : (
        <Missing refresh={refresh} />
      );
  else if (screen === 'batch')
    content =
      lotId === 'new' || (lot && lot.type === 'batch') ? (
        <BatchPage
          key={lotId}
          data={data}
          identity={identity}
          refresh={refreshSaved}
          lotId={lotId!}
          phaseKey={segments[2]}
        />
      ) : (
        <Missing refresh={refresh} />
      );
  else if (screen === 'stock')
    content = (
      <StockPage
        data={data}
        identity={identity}
        refresh={refreshSaved}
        focus={new URLSearchParams(location.search).get('lot')}
      />
    );
  else if (screen === 'stickers')
    content =
      lot?.type === 'packaging' ? <Stickers key={lot.id} data={data} lot={lot} /> : <Missing refresh={refresh} />;
  else if (screen === 'prepare')
    content = <Preparation key={location.search} data={data} identity={identity} refresh={refresh} />;
  else if (screen === 'task') {
    const pipeline = segments[1];
    if (pipeline === 'decide' && lot)
      content = (
        <main className="w-task">
          <TestReview
            key={location.pathname}
            data={data}
            lot={lot}
            identity={identity}
            refresh={refreshSaved}
            onClose={home}
          />
        </main>
      );
    else if (pipeline in pipelines && (!['check', 'stage'].includes(pipeline) || lot)) {
      const Pipeline = pipelines[pipeline as keyof typeof pipelines];
      const props: PipelineProps = {
        data,
        identity,
        settings,
        cooperativeCode: 'TEST',
        // Adding whey or ingredients is opened from a batch page, and goes back to it.
        onClose: pipeline === 'add' && lotId ? () => go(`/batch/${lotId}`) : home,
        onCompleted: pipeline === 'add' && lotId ? () => void navigate(`/batch/${lotId}`) : completed,
        onSaved: refreshSaved,
        open,
        onPrepare: prepare,
        lotId,
        checkpoint: segments[3] ? decodeURIComponent(segments[3]) : undefined,
      };
      content = (
        <main className="w-task">
          <Pipeline key={`${location.pathname}:${run}`} {...props} />
        </main>
      );
    } else content = <Missing refresh={refresh} />;
  } else if (screen === 'review' && lot)
    content = (
      <main className="w-task">
        <TestReview key={lot.id} data={data} lot={lot} identity={identity} refresh={refreshSaved} onClose={home} />
      </main>
    );
  else if (screen === 'problem' && lot)
    content = (
      <main className="w-task">
        <Problem key={lot.id} data={data} lot={lot} identity={identity} refresh={refreshSaved} onClose={home} />
      </main>
    );
  else if (screen === 'stop' && lot)
    content = (
      <main className="w-task">
        <StopBatch key={lot.id} data={data} lot={lot} identity={identity} refresh={refreshSaved} onClose={home} />
      </main>
    );
  else if (screen === 'work' && lotId)
    content = lot ? <WorkDetail key={lot.id} data={data} lot={lot} refresh={refresh} /> : <Missing refresh={refresh} />;
  else if (screen === 'work') content = <WorkList data={data} />;
  else if (screen === 'help') content = <Help userId={identity.id} refresh={refresh} />;
  else content = <Today data={data} username={identity.display_name} />;

  return (
    <SimpleContext.Provider value={context}>
      <div className="s-app w-app">
        <button
          className="w-skip"
          onClick={() => {
            const heading = mainRef.current?.querySelector<HTMLElement>('h1');
            if (heading) {
              heading.tabIndex = -1;
              heading.focus();
            }
          }}
        >
          {w('skipContent')}
        </button>
        <header className="w-header">
          <button className="w-brand" onClick={home} aria-label="WISE">
            <img src={`${import.meta.env.BASE_URL}wise.svg`} alt="" width={35} height={35} />
            <strong>WISE</strong>
          </button>
          <div className="w-header-tools">
            <ConnectionStatus onSendNow={refresh} />
            <button className="w-icon" aria-label={w('account')} onClick={() => setAccount(true)}>
              <UserRound size={22} />
            </button>
          </div>
        </header>
        <div className="w-test">
          <button onClick={() => go('/help')}>
            {w('test')}
            <CircleHelp size={15} />
          </button>
        </div>
        <div ref={mainRef} id="worker-content" className="w-content">
          {conflicts > 0 && (
            <div className="w-conflict">
              <button className="w-secondary" onClick={() => go('/help')}>
                {w('unsentTitle')}
              </button>
            </div>
          )}
          {content}
        </div>
        <DueBadge data={data} />
        <nav className="w-nav" aria-label={arabic ? 'التنقل الرئيسي' : 'Main navigation'}>
          {[
            { path: '/today', label: w('today'), Icon: Home },
            { path: '/stock', label: w('stockTab'), Icon: Package },
            { path: '/work', label: w('work'), Icon: ClipboardList },
            { path: '/help', label: w('help'), Icon: CircleHelp },
          ].map(({ path, label, Icon }) => (
            <button
              key={path}
              aria-current={
                location.pathname.startsWith(path) || (path === '/today' && screen === 'today') ? 'page' : undefined
              }
              onClick={() => go(path)}
            >
              <Icon size={23} />
              <span>{label}</span>
              {path === '/today' && dueCount > 0 && (
                <span className="w-nav-count" aria-label={w('dueTodayCount', { count: dueCount })}>
                  {dueCount}
                </span>
              )}
            </button>
          ))}
        </nav>
        <Sheet open={account} onClose={() => setAccount(false)} title={w('account')}>
          <div className="w-account">
            <p>
              <strong>{identity.display_name}</strong>
            </p>
            <button className="w-secondary" onClick={() => void i18n.changeLanguage(arabic ? 'en' : 'ar')}>
              <Languages size={20} />
              {arabic ? 'English' : 'العربية'}
            </button>
            <p>{w('signOutNote')}</p>
            <button className="w-secondary" disabled={waiting > 0} onClick={() => void session.signOut(identity.id)}>
              {w('signOut')}
            </button>
          </div>
        </Sheet>
        <Sheet open={leaveTo !== null} onClose={() => setLeaveTo(null)} title={w('unsaved')}>
          <div className="w-account">
            <p>{w('unsavedNote')}</p>
            <button className="w-primary" onClick={() => setLeaveTo(null)}>
              {w('stay')}
            </button>
            <button
              className="w-secondary"
              onClick={() => {
                const path = leaveTo;
                setLeaveTo(null);
                // "Answers on this screen have not been saved": they must not reappear in the next job either.
                clearWorkerDraft(identity.id);
                if (path) void navigate(path);
              }}
            >
              {w('leave')}
            </button>
          </div>
        </Sheet>
      </div>
    </SimpleContext.Provider>
  );
}

function Missing({ refresh }: { refresh: () => Promise<Snapshot | undefined> }) {
  const { w } = useWorkerText();
  const navigate = useNavigate();
  return (
    <main className="w-main w-empty">
      <h1>{w('missing')}</h1>
      <p>{w('missingNote')}</p>
      <button className="w-primary" onClick={() => void refresh()}>
        {w('refresh')}
      </button>
      <button className="w-secondary" onClick={() => void navigate('/work')}>
        {w('work')}
      </button>
    </main>
  );
}

function LotRow({ data, lot }: { data: Snapshot; lot: Lot }) {
  const { w, arabic } = useWorkerText();
  const name = useWorkerNames();
  const navigate = useNavigate();
  const Icon = lot.type === 'batch' ? CookingPot : lot.type === 'whey' ? Milk : Package;
  const status = statusOf(data, lot, w, arabic);
  return (
    <button className="w-lot-row" onClick={() => void navigate(`/work/${lot.id}`)}>
      <span className={`w-lot-icon w-tone-${status.tone}`}>
        <Icon size={24} />
      </span>
      <span className="w-row-content">
        <strong>{name(lot)}</strong>
        <StatusChip status={status} />
      </span>
      <ChevronRight className="s-flip" size={21} />
    </button>
  );
}

/** A batch under way: its stage as a picture in a ring that fills with the days, and what it needs. */
function BatchRow({ data, lot }: { data: Snapshot; lot: Lot }) {
  const { w, arabic } = useWorkerText();
  const name = useWorkerNames();
  const navigate = useNavigate();
  const summaries = phaseSummaries(data, lot);
  const index = Math.max(
    0,
    summaries.findIndex((s) => s.status === 'current'),
  );
  const current = summaries[index];
  const problem = problemOf(data, lot, w, arabic);
  const StageIcon = phaseIcon(current?.phase, index);
  const days = current && 'days' in current && current.days ? current : undefined;
  // How far along: the days of a long stage, otherwise the share of stages done.
  const progress = days?.day && days.days ? Math.min(1, days.day / days.days) : (index + 0.5) / summaries.length;
  const label = current ? (arabic ? current.phase.label.ar : current.phase.label.en) : '';
  return (
    <button
      className="w-lot-row"
      onClick={() => void navigate(problem?.phase ? `/batch/${lot.id}/${problem.phase.key}` : `/batch/${lot.id}`)}
    >
      <span
        className={`w-ring ${problem ? 'w-ring-bad' : ''}`}
        style={{ '--p': Math.round(progress * 100) } as CSSProperties}
        aria-hidden="true"
      >
        <span>
          <StageIcon size={24} />
        </span>
      </span>
      <span className="w-row-content">
        <strong>{name(lot)}</strong>
        <span>
          {label}
          {days?.day !== undefined && days.days
            ? ` · ${w('dayOf2').replace('{{day}}', String(days.day)).replace('{{days}}', String(days.days))}`
            : ''}
        </span>
        {problem && <StatusChip status={{ tone: 'bad', Icon: TriangleAlert, text: problem.text }} />}
      </span>
      <ChevronRight className="s-flip" size={21} />
    </button>
  );
}

function Today({ data, username }: { data: Snapshot; username: string }) {
  const { w, arabic } = useWorkerText();
  const name = useWorkerNames();
  const navigate = useNavigate();
  const sorted = [...data.lots].sort((a, b) => a.observed_at.localeCompare(b.observed_at));
  const next = sorted
    .map((lot) => ({ lot, job: nextJob(data, lot) }))
    .filter((item) => item.job && !waitingOnTime(data, item.lot, item.job));
  const review = sorted.find((lot) => lot.type === 'packaging' && lot.state === 'awaiting_review');
  const hero = next[0];
  // Batches under way, including the ones simply waiting for fermentation or drying to finish.
  const underWay = sorted.filter((lot) => lot.type === 'batch' && ['draft', 'in_production'].includes(lot.state));
  // What needs fixing comes first: batches and jars with an open problem, oldest first.
  const broken = sorted.filter(
    (lot) => ['batch', 'packaging'].includes(lot.type) && !lot.facts.abandoned && fixableProblems(data, lot.id).length,
  );
  const fix = broken.find((lot) => lot.type === 'batch');
  const fixing = fix ? problemOf(data, fix, w, arabic) : undefined;
  const deciding = sorted.filter((lot) => lot.type === 'whey' && ['received', 'hold'].includes(lot.state));
  // Other waiting jobs: not the batches listed with their stages, and not the "next" job when it is shown on its own.
  const others = next.filter((item, i) => (i > 0 || !!fix) && !underWay.includes(item.lot));
  const jars = data.lots
    .filter(
      (l) =>
        l.type === 'packaging' &&
        !['rejected', 'closed', 'recalled', 'withdrawn'].includes(l.state) &&
        (!l.expires_at || Date.parse(l.expires_at) > Date.now()),
    )
    .reduce((sum, l) => sum + Math.max(0, l.available ?? 0), 0);
  const tiles = [
    {
      key: 'fix',
      count: broken.length,
      tone: 'bad',
      Icon: TriangleAlert,
      what: w('needsFixing'),
      go: () => fix && void navigate(fixing?.phase ? `/batch/${fix.id}/${fixing.phase.key}` : `/batch/${fix.id}`),
    },
    {
      key: 'whey',
      count: deciding.length,
      tone: 'warn',
      Icon: Milk,
      what: w('tileWhey'),
      go: () => deciding[0] && void navigate(`/whey/${deciding[0].id}`),
    },
    {
      key: 'batches',
      count: underWay.length,
      tone: 'go',
      Icon: CookingPot,
      what: w('tileBatches'),
      go: () => document.getElementById('today-batches')?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    },
    {
      key: 'jars',
      count: jars,
      tone: 'ok',
      Icon: Package,
      what: w('jarsInStock'),
      go: () => void navigate('/stock'),
    },
  ] as const;
  // Packing is done on the batch's own page; sales are left out for now (project lead, D5).
  const actions = [
    { key: 'receive' as const, Icon: Milk, show: !!hero || !!review || underWay.length > 0, path: '/receive' },
    // Always offered: with no usable whey, the new batch page says so and links to receiving.
    { key: 'batch' as const, Icon: CookingPot, show: true, path: '/batch/new' },
  ].filter((a) => a.show);
  return (
    <main className="w-main">
      <div className="w-page-intro">
        <p className="w-eyebrow">
          {dateText(new Date().toISOString(), arabic)} · {username}
        </p>
        <h1>{w('welcome')}</h1>
      </div>
      {data.lots.length > 0 && (
        <section className="w-tiles" aria-label={w('glance')}>
          {tiles.map(({ key, count, tone, Icon, what, go }) => (
            <button
              key={key}
              className={`w-tile ${count ? (tone === 'go' ? '' : `w-tile-${tone}`) : 'w-tile-zero'}`}
              disabled={!count}
              onClick={go}
            >
              <span className="w-tile-top">
                <span className="w-tile-num">{count}</span>
                <Icon size={24} aria-hidden="true" />
              </span>
              <span className="w-tile-what">{what}</span>
            </button>
          ))}
        </section>
      )}
      {fix && fixing ? (
        <section className="w-fix" aria-labelledby="today-fix">
          <span className="w-fix-icon" aria-hidden="true">
            <TriangleAlert size={28} />
          </span>
          <div>
            <p className="w-eyebrow">{w('needsFixing')}</p>
            <h2 id="today-fix">{name(fix)}</h2>
            <p>{fixing.text}</p>
            <p>{w('fixThen')}</p>
            <button
              className="w-primary"
              onClick={() => void navigate(fixing.phase ? `/batch/${fix.id}/${fixing.phase.key}` : `/batch/${fix.id}`)}
            >
              {w('fixIt')}
              <ArrowRight className="s-flip" size={21} />
            </button>
          </div>
        </section>
      ) : !data.suppliers.length ? (
        <section className="w-hero">
          <span className="w-hero-icon">
            <Milk size={32} />
          </span>
          <p className="w-eyebrow">{w('receive')}</p>
          <h2>{w('setupNeeded')}</h2>
          <p>{w('setupNote')}</p>
          <button className="w-primary" onClick={() => void navigate('/prepare?section=supplier&return=%2Freceive')}>
            <Plus size={21} />
            {w('addSupplier')}
          </button>
        </section>
      ) : hero?.job ? (
        <section className="w-hero">
          <p className="w-eyebrow">{w('next')}</p>
          <h2>{w(jobWord(hero.job))}</h2>
          <p>{name(hero.lot)}</p>
          <span className="w-stage-note">{lotStatus(data, hero.lot, arabic, w)}</span>
          <button className="w-primary" onClick={() => void navigate(taskPath(hero.job!))}>
            {w('continue')}
            <ArrowRight className="s-flip" size={21} />
          </button>
        </section>
      ) : review ? (
        <section className="w-hero">
          <p className="w-eyebrow">{w('next')}</p>
          <h2>{w('reviewPack')}</h2>
          <p>{name(review)}</p>
          <button className="w-primary" onClick={() => void navigate(`/review/${review.id}`)}>
            {w('continue')}
            <ArrowRight size={21} />
          </button>
        </section>
      ) : (
        <section className="w-hero">
          <span className="w-hero-icon">
            <Check size={30} />
          </span>
          <h2>{data.lots.length ? w('noTasks') : w('receive')}</h2>
          <p>{data.lots.length ? w('noTasksNote') : w('emptyNote')}</p>
          <button className="w-primary" onClick={() => void navigate('/receive')}>
            <Milk size={21} />
            {w('receive')}
          </button>
        </section>
      )}
      {actions.length > 0 && (
        <section className="w-section">
          <h2>{w('start')}</h2>
          <div className="w-actions">
            {actions.map(({ key, Icon, path }) => (
              <button key={key} onClick={() => void navigate(path)}>
                <Icon size={26} />
                <span>{w(key)}</span>
                <ChevronRight className="s-flip" size={19} />
              </button>
            ))}
          </div>
        </section>
      )}
      <DueToday data={data} />
      {underWay.length > 0 && (
        <section className="w-section" id="today-batches">
          <h2>{w('batchesUnderWay')}</h2>
          <div className="w-list">
            {underWay.map((lot) => (
              <BatchRow key={lot.id} data={data} lot={lot} />
            ))}
          </div>
        </section>
      )}
      {others.length > 0 && (
        <section className="w-section">
          <h2>{w('jobs')}</h2>
          <div className="w-list">
            {others.slice(0, 3).map(({ lot }) => (
              <LotRow key={lot.id} data={data} lot={lot} />
            ))}
          </div>
        </section>
      )}
      {data.lots.length > 0 && (
        <section className="w-section">
          <div className="w-section-head">
            <h2>{w('work')}</h2>
            <button className="w-text" onClick={() => void navigate('/work')}>
              {w('allWork')}
            </button>
          </div>
          <div className="w-list">
            {[...data.lots]
              .reverse()
              .slice(0, 3)
              .map((lot) => (
                <LotRow key={lot.id} data={data} lot={lot} />
              ))}
          </div>
        </section>
      )}
    </main>
  );
}

/** The daily jobs not done yet today: kneading while fermenting, the drying temperature while drying (Dec 2026). */
function DueToday({ data }: { data: Snapshot }) {
  const { w } = useWorkerText();
  const name = useWorkerNames();
  const navigate = useNavigate();
  const due = dueToday(data);
  if (!due.length) return null;
  return (
    <section className="w-section w-due" aria-labelledby="today-due">
      <h2 id="today-due">
        <BellRing size={22} aria-hidden="true" />
        {w('dueTodayTitle')}
      </h2>
      <div className="w-list">
        {due.map(({ lot, checkpoint, phase }) => {
          const knead = checkpoint.key === 'kneading';
          const Icon = knead ? Hand : Thermometer;
          return (
            <button
              key={`${lot.id}:${checkpoint.key}`}
              className="w-lot-row w-due-row"
              onClick={() => void navigate(`/batch/${lot.id}/${phase.key}`)}
            >
              <span className="w-lot-icon w-tone-warn" aria-hidden="true">
                <Icon size={24} />
              </span>
              <span className="w-row-content">
                <strong>{w(knead ? 'dueKnead' : 'dueDryingTemp')}</strong>
                <small>{name(lot)}</small>
              </span>
              <ChevronRight className="s-flip" size={21} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** The app icon shows how many daily jobs are left today, where the phone supports it (installed app). */
function DueBadge({ data }: { data: Snapshot | undefined }) {
  const count = data ? dueToday(data).length : 0;
  useEffect(() => {
    const nav = navigator as Navigator & {
      setAppBadge?: (n?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (count > 0) void nav.setAppBadge?.(count).catch(() => undefined);
    else void nav.clearAppBadge?.().catch(() => undefined);
  }, [count]);
  return null;
}

function WorkList({ data }: { data: Snapshot }) {
  const { w } = useWorkerText();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const filter = params.get('type') ?? 'all';
  const navigate = useNavigate();
  const name = useWorkerNames();
  const items = data.lots
    .filter(
      (lot) =>
        (filter === 'all' || lot.type === filter) &&
        `${name(lot)} ${lot.code} ${lot.facts.name ?? ''}`
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase()),
    )
    .sort((a, b) => b.observed_at.localeCompare(a.observed_at));
  return (
    <main className="w-main">
      <div className="w-page-intro">
        <h1>{w('work')}</h1>
      </div>
      <label className="w-search">
        <Search size={22} />
        <span className="sr-only">{w('search')}</span>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={w('search')} type="search" />
      </label>
      <div className="w-tabs" aria-label={w('work')}>
        {(
          [
            ['all', 'all'],
            ['whey', 'whey'],
            ['batch', 'batches'],
            ['packaging', 'stock'],
            ['packaging_material', 'materials'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            aria-pressed={filter === value}
            onClick={() => setParams(value === 'all' ? {} : { type: value })}
          >
            {w(label)}
          </button>
        ))}
      </div>
      {items.length ? (
        <div className="w-list">
          {items.map((lot) => (
            <LotRow key={lot.id} data={data} lot={lot} />
          ))}
        </div>
      ) : (
        <section className="w-card w-empty">
          <ClipboardList size={38} />
          <h2>{query || filter !== 'all' ? w('noMatch') : w('empty')}</h2>
          <p>{w('emptyNote')}</p>
          {query || filter !== 'all' ? (
            <button
              className="w-secondary"
              onClick={() => {
                setQuery('');
                setParams({});
              }}
            >
              {w('clear')}
            </button>
          ) : (
            <button className="w-primary" onClick={() => void navigate('/receive')}>
              {w('receive')}
            </button>
          )}
        </section>
      )}
      <div className="w-secondary-actions">
        <button className="w-text" onClick={() => void navigate('/prepare?section=supplier')}>
          {w('addSupplier')}
        </button>
        <button className="w-text" onClick={() => void navigate('/prepare?section=materials')}>
          {w('addMaterial')}
        </button>
      </div>
    </main>
  );
}

function Help({ userId, refresh }: { userId: string; refresh: () => Promise<Snapshot | undefined> }) {
  const { w } = useWorkerText();
  const navigate = useNavigate();
  return (
    <main className="w-main w-narrow">
      <h1>{w('help')}</h1>
      <PendingChanges userId={userId} refresh={refresh} />
      <section className="w-card">
        <h2>{w('how')}</h2>
        <ol className="w-help-steps">
          {(['helpReceive', 'helpBatch', 'helpPack', 'helpSave'] as const).map((key) => (
            <li key={key}>{w(key)}</li>
          ))}
        </ol>
      </section>
      <section className="w-card">
        <h2>{w('prepare')}</h2>
        <p>{w('prepareNote')}</p>
        <button className="w-secondary" onClick={() => void navigate('/prepare?section=supplier')}>
          <Plus size={20} />
          {w('addSupplier')}
        </button>
        <button className="w-secondary" onClick={() => void navigate('/prepare?section=materials')}>
          <Package size={20} />
          {w('addMaterial')}
        </button>
      </section>
      <section className="w-card">
        <h2>{w('procedure')}</h2>
        <p>{w('procedureNote')}</p>
        <p>{w('testHelp')}</p>
        <p>{w('limitation')}</p>
      </section>
    </main>
  );
}
