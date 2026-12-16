import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const endpoint = 'https://script.google.com/macros/s/wise-test-stub/exec';
const mode = 'username-only-v2';
type RecordEntry = { id: string; value: unknown; createdBy: string; updatedBy: string };
// The deployed Apps Script's own answer to a scanned QR sticker, run as it is written.
const publicJar = new Function(
  readFileSync(new URL('../deploy/google-file-backend/Code.gs', import.meta.url), 'utf8').replace(/^\uFEFF/, '') +
    '\nreturn publicJar_;',
)() as (state: { records: RecordEntry[] }, token: unknown) => Record<string, unknown>;

function service(legacy = false) {
  let version = 0,
    generation = 1;
  let records: RecordEntry[] = [];
  let users: { username: string }[] = [];
  const epoch = () => 'workspace-' + generation;
  async function connect(context: BrowserContext) {
    await context.addInitScript(() => localStorage.setItem('wise-language', 'en'));
    await context.route(endpoint, async (route) => {
      const request = route.request();
      let reply: unknown = { ok: true, ready: true, mode: legacy ? undefined : mode };
      if (request.method() === 'POST') {
        const input = request.postDataJSON();
        if (legacy) reply = { ok: false, error: 'invalid_credentials' };
        else if (input.action === 'public') reply = { ok: true, data: publicJar({ records }, input.token) };
        else if (input.action === 'login') {
          if (!users.some((user) => user.username === input.username)) {
            users.push({ username: input.username });
            version++;
          }
          reply = { ok: true, mode, epoch: epoch(), user: { username: input.username, canWrite: true } };
        } else if (input.epoch !== epoch()) reply = { ok: false, error: 'workspace_reset' };
        else if (input.action === 'read') reply = { ok: true, data: { epoch: epoch(), version, records, users } };
        else if (input.version !== version) reply = { ok: false, error: 'conflict_reload' };
        else {
          records.push({ id: input.id, value: input.value, createdBy: input.username, updatedBy: input.username });
          reply = { ok: true, version: ++version };
        }
      }
      await route.fulfill({ json: reply });
    });
  }
  return {
    connect,
    records: () => records,
    users: () => users,
    reset() {
      generation++;
      version = 0;
      records = [];
      users = [];
    },
  };
}

async function signIn(page: Page, username: string, path = '#/today') {
  await page.goto('/wise-trace-test/' + path);
  await expect(page.getByRole('heading', { name: 'WISE testing workspace' })).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByRole('button', { name: 'Start testing', exact: true }).click();
  await expect(page.locator('.w-nav')).toBeVisible();
}

async function addSupplier(page: Page) {
  await page.goto('/wise-trace-test/#/prepare?section=supplier');
  await page.getByLabel('Supplier name', { exact: true }).fill('Valley Dairy');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Saved', exact: true })).toBeVisible();
}

type Envelope = { action: string; id: string; payload: Record<string, unknown> };
type Rec = { id: string; value: { envelope: Envelope } };
const recordsOf = (backend: ReturnType<typeof service>) => backend.records() as unknown as Rec[];
const actions = (backend: ReturnType<typeof service>, action: string) =>
  recordsOf(backend)
    .map((r) => r.value.envelope)
    .filter((e) => e.action === action);

/** Fills the one-page delivery form and saves it. Choices not named are answered with their first option. */
async function receive(
  page: Page,
  {
    navigate = true,
    amount = '120',
    ph = '5.2' as string | null,
    temperature = '4',
    age = /Within the last 6 hours/,
  } = {},
) {
  if (navigate) await page.goto('/wise-trace-test/#/receive');
  await expect(page.getByRole('heading', { name: 'Receive whey', level: 1 })).toBeVisible();
  await page.getByRole('textbox', { name: /^How much whey\?/ }).fill(amount);
  await page.getByRole('radio', { name: age }).click();
  if (ph === null) await page.getByRole('button', { name: 'No meter today: not measured' }).first().click();
  else await page.getByRole('textbox', { name: /^pH/ }).fill(ph);
  await page.getByRole('textbox', { name: /^Reception temperature/ }).fill(temperature);
  for (const group of await page.locator('main [role="radiogroup"]').all())
    if (!(await group.locator('[aria-checked="true"]').count())) await group.locator('[role="radio"]').first().click();
  await page.getByRole('button', { name: 'Save delivery' }).click();
}

/** Starts a batch from the new-batch page with this much whey; the hygiene list is ticked as given. */
async function startBatch(page: Page, whey = '40', hygiene: 'all' | 'none' | number = 'all') {
  await page.goto('/wise-trace-test/#/batch/new');
  await expect(page.getByRole('heading', { name: 'New batch', level: 1 })).toBeVisible();
  if (hygiene === 'all') await page.getByRole('button', { name: 'All OK', exact: true }).click();
  else if (typeof hygiene === 'number')
    for (let i = 0; i < hygiene; i++) await page.locator('.b-ticks input[type=checkbox]').nth(i).check();
  await page.getByRole('textbox', { name: /^Whey/ }).first().fill(whey);
  await page.getByRole('button', { name: 'Start batch' }).click();
  await expect(page).toHaveURL(/#\/batch\/(?!new)[\w-]+$/);
}

/**
 * Receives a delivery into the inventory from the usual list: tap the item, how much, the supplier (added the first
 * time), the expiry date and price, the inspection, then accept. Starts on the receive-items page.
 */
async function addMaterial(
  page: Page,
  item: string | RegExp,
  amount: string,
  { expiry = '2027-12-31', price = '10', supplier = 'Village shop' } = {},
) {
  await page.getByRole('button', { name: item }).click();
  await page.getByLabel('How much arrived?').fill(amount);
  const known = page.locator('.r-suppliers').getByRole('button', { name: supplier, exact: true });
  if (await known.count()) await known.click();
  else {
    await page.locator('.r-suppliers').getByRole('button', { name: 'New supplier' }).click();
    await page.getByLabel('Supplier name').fill(supplier);
  }
  if (expiry) await page.locator('.m-form input[type=date]').fill(expiry);
  await page.getByLabel('Price paid for all of it').fill(price);
  await page.locator('.m-group').filter({ hasText: 'Check it before' }).getByRole('button', { name: 'All OK' }).click();
  await page.getByRole('button', { name: 'Accept and add to stock' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'added.' })).toBeVisible();
}

/** Presses a page's finishing button, confirming an early or incomplete finish when asked, until the step is done. */
async function finishPage(page: Page, name: string) {
  const button = page.getByRole('button', { name, exact: true });
  const anyway = page.getByRole('button', { name: 'Move on anyway', exact: true });
  await button.click();
  await expect(button.or(anyway)).toBeVisible();
  if (await anyway.isVisible()) await anyway.click();
  await expect(button.or(anyway)).toHaveCount(0);
}

test('live bookmarks open one worker view; new names share records and stay signed in', async ({
  page,
  context,
  browser,
}) => {
  const backend = service();
  await backend.connect(context);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page, 'alice', '#/batches');
  await expect(page.getByRole('heading', { name: 'My work', exact: true })).toBeVisible();
  await expect(page.locator('.w-nav button')).toHaveCount(4);
  await expect(page.getByText('Organization', { exact: true })).toHaveCount(0);
  await addSupplier(page);
  await receive(page);
  // Whey within every limit is ready to use at once; the record says the decision was automatic (lead, D2).
  await expect(page.getByRole('heading', { name: 'Ready to use' })).toBeVisible();
  await expect.poll(() => backend.records().length).toBe(3);
  expect(actions(backend, 'testing_review')[0].payload).toMatchObject({ outcome: 'accepted', automatic: true });
  // The next delivery starts empty; last time's amount is one tap away, never filled in silently.
  await page.goto('/wise-trace-test/#/today');
  await page.goto('/wise-trace-test/#/receive');
  await expect(page.getByRole('textbox', { name: /^How much whey\?/ })).toHaveValue('');
  await expect(page.getByRole('button', { name: /^Last time: 120 kg/ })).toBeVisible();
  const second = await browser.newContext();
  try {
    await backend.connect(second);
    const other = await second.newPage();
    await signIn(other, 'bob', '#/work');
    await expect(other.locator('.w-lot-row')).toHaveCount(1);
    await expect(other.locator('.w-lot-row')).toContainText('Valley Dairy');
    await expect(other.locator('.w-lot-row')).not.toContainText('~WL');
  } finally {
    await second.close();
  }
  await page.goto('/wise-trace-test/#/work');
  await page.reload();
  await expect(page.locator('.w-lot-row')).toHaveCount(1);
  expect(backend.users().map((user) => user.username)).toEqual(['alice', 'bob']);
  expect(errors).toEqual([]);
});

test('a first supplier can be added from the receive page and returns to it', async ({ page, context }) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice', '#/receive');
  await page.getByRole('button', { name: 'Add a supplier' }).click();
  await page.getByLabel('Supplier name', { exact: true }).fill('Valley Dairy');
  await page.getByRole('button', { name: 'Save and return to the job' }).click();
  await expect(page).toHaveURL(/#\/receive/);
  await expect(page.getByRole('radio', { name: 'Valley Dairy' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('textbox', { name: /^How much whey\?/ })).toBeVisible();
});

test('workspace reset removes old cached records and queued uploads', async ({ page, context }) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  backend.reset();
  await page.reload();
  await expect(page.getByText('Valley Dairy', { exact: true })).toHaveCount(0);
  await expect.poll(() => backend.records().length).toBe(0);
  await page.goto('/wise-trace-test/#/today');
  await expect(page.getByRole('heading', { name: 'Add your first supplier' })).toBeVisible();
  expect(backend.users().map((user) => user.username)).toEqual(['alice']);
});

test('a batch goes from whey to packed pouches on its four stage pages', async ({ page, context }) => {
  test.setTimeout(150000);
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  await page.getByRole('button', { name: 'Start a batch with it' }).click();
  await expect(page).toHaveURL(/#\/batch\/new/);
  // The whey box starts empty; using all of it is one deliberate tap.
  const whey = page.getByRole('textbox', { name: /^Whey/ }).first();
  await expect(whey).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Start batch' })).toBeDisabled();
  await page.getByRole('button', { name: 'Use all: 120 kg' }).click();
  await expect(whey).toHaveValue('120');
  await startBatch(page, '40');
  const batch = actions(backend, 'batch')[0];
  expect(batch.payload.allocations).toHaveLength(1);
  expect(actions(backend, 'allocation')).toHaveLength(0);
  // The hygiene check done before starting is saved on the batch.
  expect(actions(backend, 'checkpoint')[0].payload).toMatchObject({ definition_key: 'hygiene' });
  await expect(page.getByRole('navigation', { name: 'Steps of this batch' })).toBeVisible();
  await expect(page.locator('.b-totals')).toContainText('40 kg');
  await page.screenshot({ path: 'out/worker-revamp/batch-desktop.png', fullPage: true });
  // Mix -> Ferment: today's kneading is one tap; finishing on day 1 asks first.
  await finishPage(page, 'Move to Ferment');
  await expect(page).toHaveURL(/\/ferment$/);
  await page.getByRole('button', { name: 'Done today' }).click();
  await expect(page.locator('.b-log li')).toHaveCount(1);
  await page.getByRole('button', { name: 'Move to Dry' }).click();
  await expect(page.getByText('This step usually takes about 7 days.')).toBeVisible();
  await page.getByRole('button', { name: 'Move on anyway' }).click();
  await expect(page).toHaveURL(/\/dry$/);
  // Dry: a reading with its safe range.
  await page.getByRole('textbox', { name: /^Drying inspection/ }).fill('24.3');
  await page.getByRole('button', { name: 'Save reading' }).click();
  await expect(page.locator('.b-log li')).toContainText('24.3');
  await finishPage(page, 'Move to Pack');
  await expect(page).toHaveURL(/\/pack$/);
  await finishPage(page, 'Ground and sieved');
  // Pack: no pouches in stock. Production only uses stock, so the tip leads to Stock to receive them first.
  await expect(page.locator('.b-tip')).toContainText('No empty pouches or jars in stock. Add it in Stock first.');
  await page.locator('.b-tip').getByRole('button', { name: 'Go to Stock' }).click();
  await expect(page).toHaveURL(/#\/stock$/);
  await page.getByRole('button', { name: 'Receive items' }).click();
  await addMaterial(page, /^Bags/, '100', { expiry: '' });
  // A usual item is saved under its key and English name, whatever the phone's language, with its delivery.
  const bags = actions(backend, 'receipt').at(-1)!;
  expect(bags.payload).toMatchObject({
    type: 'packaging_material',
    unit: 'unit',
    supplier_id: expect.any(String),
    facts: { item: 'bags', name: 'Bags', container: true, price_total: 10, currency: 'USD', decision: 'accepted' },
  });
  expect(backend.records().some((r) => r.id !== bags.id && JSON.stringify(r.value).includes('Village shop'))).toBe(
    true,
  );
  // Every jar takes one shared label: none are in stock yet, so they are received too.
  await addMaterial(page, /^Labels/, '12', { expiry: '' });
  await page.goto('/wise-trace-test/#/batch/' + batch.id);
  await expect(page.locator('.b-labels')).toContainText('One label for each jar · 12 in stock');
  await page.getByRole('radio', { name: 'Kraft', exact: true }).click();
  await page.getByRole('radio', { name: '500 g', exact: true }).click();
  await page.getByRole('textbox', { name: /^How many pouches/ }).fill('10');
  for (const group of await page.locator('.b-card [role="radiogroup"]').all())
    if (!(await group.locator('[aria-checked="true"]').count())) await group.locator('[role="radio"]').first().click();
  const reason = page.getByLabel('Explain the difference');
  if (await reason.count()) await reason.fill('Test batch dried more than usual');
  await expect(page.locator('.b-labels')).toContainText('Uses 10 · 2 left after packing');
  await page.getByRole('button', { name: 'Pack 10' }).click();
  // No open problems and a normal yield: the jars go straight into stock, with no separate review.
  await expect(page.locator('.b-inputs')).toContainText('10 × 0.5 kg');
  await expect(page.locator('.b-inputs')).toContainText('In stock');
  const packaging = actions(backend, 'packaging')[0];
  expect(actions(backend, 'testing_review').at(-1)!.payload).toMatchObject({
    lot_id: packaging.id,
    outcome: 'released',
    automatic: true,
  });
  expect(packaging.payload.label_lots).toEqual([{ lot_id: actions(backend, 'receipt').at(-1)!.id, quantity: 10 }]);
  // Packing can take more than one session, even once the first jars are in stock; 2 labels are not enough for 4.
  await page.getByRole('textbox', { name: /^How many pouches/ }).fill('4');
  await expect(page.locator('.b-missing')).toContainText('Needs 4 · only 2 in stock');
  await expect(page.locator('.b-missing')).toContainText('Add it in Stock first.');
  await expect(page.getByRole('button', { name: 'Pack 4' })).toBeDisabled();
  await page.goto('/wise-trace-test/#/prepare?section=materials');
  await addMaterial(page, /^Labels/, '50', { expiry: '' });
  await page.goto('/wise-trace-test/#/batch/' + batch.id);
  await page.getByRole('textbox', { name: /^How many pouches/ }).fill('4');
  await page.getByRole('button', { name: 'Pack 4' }).click();
  await expect(page.locator('.b-inputs li')).toHaveCount(2);
  // The oldest labels go first: the last 2 of the first delivery, then 2 of the new one.
  expect(actions(backend, 'packaging')[1].payload.label_lots).toHaveLength(2);
  // Each packing prints its own QR sticker, one per jar, so jars of different batches never mix.
  await page
    .locator('.b-inputs li')
    .filter({ hasText: '10 × 0.5' })
    .getByRole('button', { name: 'QR stickers' })
    .click();
  await expect(page).toHaveURL(new RegExp(`#/stickers/${packaging.id}$`));
  await expect(page.getByRole('heading', { name: 'QR stickers for these jars', level: 1 })).toBeVisible();
  const code = `PK-${packaging.id.slice(0, 6).toUpperCase()}`;
  await expect(page.locator('.q-code')).toContainText(code);
  await expect(page.getByRole('img', { name: `Sticker for jars ${code}` })).toBeVisible();
  await expect(page.getByLabel('How many stickers?')).toHaveValue('10');
  await expect(page.getByRole('button', { name: 'Print 10 stickers' })).toBeEnabled();
  await expect(page.locator('.q-sheet img')).toHaveCount(10);
  await page.getByRole('radio', { name: /50 × 30/ }).click();
  await expect(page.getByRole('radio', { name: /50 × 30/ })).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: 'out/worker-revamp/stickers.png', fullPage: true });
  // Scanning the sticker opens that packing's public page, with the same ID.
  const scan = await context.newPage();
  await scan.goto(`/wise-trace-test/p/?t=${packaging.id}`);
  await expect(scan.locator('#lot')).toHaveText(code);
  await expect(scan.locator('#best-before')).toHaveText(String(packaging.payload.best_before));
  await expect(scan.locator('#feedback')).toBeHidden();
  await scan.close();
  // Stock: 3 jars sold, with no price or customer (lead, D5).
  await page.locator('.w-nav').getByRole('button', { name: 'Stock', exact: true }).click();
  await expect(page.locator('.b-stock-totals')).toContainText('14');
  // Oldest jars first.
  await expect(page.locator('.b-stock-big > span')).toHaveText(['10', '4']);
  const card = page.locator('.b-card').filter({ has: page.locator('.b-stock-big small', { hasText: '/ 10' }) });
  await card.getByRole('button', { name: 'Sold', exact: true }).click();
  await card.getByRole('textbox', { name: /^How many jars/ }).fill('3');
  await card.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card.locator('.b-stock-big > span')).toHaveText('7');
  await expect(card.getByRole('status')).toHaveText('3 jars out. 7 left.');
  await expect(page.locator('.b-out-list')).toContainText('3 jars out: Sold');
  expect(actions(backend, 'movement')[0].payload).toMatchObject({ lot_id: packaging.id, type: 'sold', quantity: -3 });
  expect(actions(backend, 'sale')).toHaveLength(0);
  await page.goto('/wise-trace-test/#/work/' + packaging.id);
  await page.getByText('History', { exact: true }).click();
  await expect(page.locator('.w-timeline')).toContainText('3 jars out: Sold');
  await expect(page.locator('.w-timeline')).not.toContainText('undefined');
  // The old sale screen leads to Stock instead.
  await page.goto('/wise-trace-test/#/task/sell/' + packaging.id);
  await expect(page).toHaveURL(/#\/stock\?lot=/);
});

test('mobile Arabic layout, plain history and account controls stay inside the worker app', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  await startBatch(page);
  await page.goto('/wise-trace-test/#/work');
  await page.locator('.w-lot-row').filter({ hasText: 'Whey' }).click();
  await expect(page.locator('details').first()).not.toHaveAttribute('open');
  await page.getByText('History', { exact: true }).click();
  await expect(page.locator('.w-timeline')).toContainText('within the limits (automatic)');
  await expect(page.locator('.w-timeline')).not.toContainText('equipment_id');
  await page.getByRole('button', { name: 'Your account', exact: true }).click();
  await page.getByRole('button', { name: 'العربية', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('.w-nav button')).toHaveCount(4);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(await fits()).toBe(true);
  expect(
    await page
      .locator('.w-header button,.w-nav button,.w-test button')
      .evaluateAll((buttons) => buttons.every((button) => button.getBoundingClientRect().height >= 48)),
  ).toBe(true);
  await page.screenshot({ path: 'out/worker-revamp/arabic-mobile.png', fullPage: true });
  // The batch page in Arabic: four steps in a row, nothing wider than the phone.
  await page.goto('/wise-trace-test/#/today');
  await page.locator('#today-batches .w-lot-row').first().click();
  await expect(page.locator('.b-step')).toHaveCount(4);
  expect(await fits()).toBe(true);
  await page.screenshot({ path: 'out/worker-revamp/arabic-batch.png', fullPage: true });
});

test('offline receiving stays on the device and sends once when reconnected', async ({ page, context }) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await page.goto('/wise-trace-test/#/receive');
  await expect(page.getByRole('heading', { name: 'Receive whey', level: 1 })).toBeVisible();
  await context.setOffline(true);
  await receive(page, { navigate: false });
  await expect(page.getByRole('heading', { name: 'Ready to use' })).toBeVisible();
  expect(backend.records()).toHaveLength(1);
  await context.setOffline(false);
  await page.locator('.w-header .status-pill').click();
  await page.getByRole('button', { name: 'Send now', exact: true }).click();
  await expect.poll(() => backend.records().length).toBe(3);
});

test('a changed shared quantity produces a recoverable conflict instead of a partial batch', async ({
  page,
  context,
}) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  await expect(page.getByRole('heading', { name: 'Ready to use' })).toBeVisible();
  await page.goto('/wise-trace-test/#/batch/new');
  await page.getByRole('textbox', { name: /^Whey/ }).first().fill('40');
  // Someone else uses 100 kg of the same whey first.
  const entry = recordsOf(backend).find((r) => r.value.envelope.action === 'receipt')!;
  const id = crypto.randomUUID();
  backend.records().push({
    id,
    createdBy: 'alice',
    updatedBy: 'alice',
    value: {
      kind: 'wise-action',
      envelope: {
        ...entry.value.envelope,
        id,
        action: 'batch',
        payload: { allocations: [{ input_lot_id: entry.id, quantity: 100, unit: 'kg' }] },
      },
    },
  });
  await page.getByRole('button', { name: 'Start batch' }).click();
  await expect(page.locator('.w-error')).toHaveText('Allocation exceeds available stock.');
  await expect(page).toHaveURL(/#\/batch\/new/);
  expect(backend.records()).toHaveLength(4);
  // The refused record is removed at once: nothing is left to clean up, and the amount is corrected here.
  await expect(page.locator('.w-conflict')).toHaveCount(0);
  await page.getByRole('textbox', { name: /^Whey/ }).first().fill('20');
  await page.getByRole('button', { name: 'Start batch' }).click();
  await expect(page).toHaveURL(/#\/batch\/(?!new)/);
  expect(backend.records()).toHaveLength(5);
});

test('a critical check not done yet stops the batch from moving on, and recording it once lets it go', async ({
  page,
  context,
}) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  await startBatch(page, '40', 'none');
  expect(actions(backend, 'checkpoint')).toHaveLength(0);
  await expect(page.getByText('Fix first: Pre-production hygiene')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Move to Ferment' })).toBeDisabled();
  const hygiene = page.locator('.b-card').filter({ hasText: 'Pre-production hygiene' });
  await hygiene.getByRole('button', { name: 'All OK', exact: true }).click();
  await expect(hygiene.locator('.b-badge')).toHaveText('OK');
  expect(actions(backend, 'checkpoint')).toHaveLength(1);
  await expect(page.getByRole('button', { name: 'Move to Ferment' })).toBeEnabled();
});

test('a failed critical check is fixed by the worker: what was done, then a passing recheck closes it', async ({
  page,
  context,
}) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  // Only the first hygiene item is right: the check is saved as not right.
  await startBatch(page, '40', 1);
  expect(actions(backend, 'checkpoint')[0].payload).toMatchObject({ values: { all_ok: false } });
  const hygiene = page.locator('.b-card').filter({ hasText: 'Pre-production hygiene' });
  await expect(hygiene.locator('.b-badge')).toHaveText('Needs fixing');
  await expect(page.getByRole('button', { name: 'Move to Ferment' })).toBeDisabled();
  await expect(page.locator('.b-step').first()).toContainText('Mix');
  await expect(page.locator('.b-step-problem')).toHaveCount(1);
  // "Something else" needs a few words; a listed fix does not.
  await hygiene.getByRole('button', { name: 'Something else' }).click();
  await expect(hygiene.getByRole('button', { name: 'All OK', exact: true })).toHaveCount(0);
  await hygiene.getByRole('button', { name: 'Cleaned again' }).click();
  await hygiene.getByLabel('In a few words').fill('Washed the drums again');
  await hygiene.getByRole('button', { name: 'All OK', exact: true }).click();
  await expect(hygiene.locator('.b-badge')).toHaveText('OK');
  const resolve = actions(backend, 'testing_resolve');
  expect(resolve).toHaveLength(1);
  expect(resolve[0].payload).toMatchObject({ definition_key: 'hygiene', corrective_action: 'cleaned' });
  expect(String(resolve[0].payload.reason)).toContain('Washed the drums again');
  await expect(page.getByRole('button', { name: 'Move to Ferment' })).toBeEnabled();
});

test('numbers are read as typed on a phone and refused where they are typed', async ({ page, context }) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await page.goto('/wise-trace-test/#/receive');
  const box = page.getByRole('textbox', { name: /^How much whey\?/ });
  await box.fill('0');
  await expect(page.locator('.s-error')).toHaveText('Enter an amount above zero.');
  await box.fill('abc');
  await expect(page.locator('.s-error')).toHaveText('Enter a number.');
  // A decimal comma used to lose its comma: "12,5" was saved as 125.
  await box.fill('12,5');
  await expect(page.locator('.s-read-as')).toHaveText('Saved as 12.5 kg');
  // Arabic-Indic digits used to leave the box empty with no message.
  await box.fill('١٢٠');
  await expect(page.locator('.s-read-as')).toHaveText('Saved as 120 kg');
  // The age is a choice, never pre-filled: nothing is saved until it is answered.
  await expect(page.getByRole('radio', { name: /Within the last 6 hours/ })).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByRole('button', { name: 'Save delivery' })).toBeDisabled();
});

test('the app reopens without a connection and keeps unsent work', async ({ page, context }) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await page.goto('/wise-trace-test/#/work');
  // The shared file cannot be reached (the page itself still loads from the device).
  await context.route(endpoint, (route) => route.abort());
  await page.reload();
  await expect(page.locator('.w-nav')).toBeVisible();
  await expect(page.getByLabel('Username', { exact: true })).toHaveCount(0);
});

test('leaving an unsaved delivery asks first, keeps it on reload, and a left one never carries over', async ({
  page,
  context,
}) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await page.goto('/wise-trace-test/#/receive');
  const box = page.getByRole('textbox', { name: /^How much whey\?/ });
  await box.fill('40');
  await page.locator('.w-nav').getByRole('button', { name: 'My work', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Leave this job?' })).toBeVisible();
  await page.getByRole('button', { name: 'Keep working', exact: true }).click();
  await expect(box).toHaveValue('40');
  await page.reload();
  await expect(box).toHaveValue('40');
  await page.locator('.w-nav').getByRole('button', { name: 'My work', exact: true }).click();
  await page.getByRole('button', { name: 'Leave job', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My work', exact: true })).toBeVisible();
  // Nothing of the left delivery is kept, under any address.
  expect(
    await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('wise-worker-draft'))),
  ).toEqual([]);
  await page.goto('/wise-trace-test/#/receive');
  await expect(box).toHaveValue('');
});

test('an old Google deployment gives an update message instead of asking for a key', async ({ page, context }) => {
  const backend = service(true);
  await backend.connect(context);
  await page.goto('/wise-trace-test/');
  await page.getByLabel('Username', { exact: true }).fill('alice');
  await page.getByRole('button', { name: 'Start testing', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Testing is being updated. Please try again shortly.');
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
});

test('whey outside the limits waits for a decision, and is used only with a reason and then flagged', async ({
  page,
  context,
}) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page, { ph: '7.5' });
  await expect(page.getByRole('heading', { name: 'Outside the limits' })).toBeVisible();
  await expect(page.locator('.b-outcome')).toContainText('pH 7.5 (Safe range 4–6)');
  expect(actions(backend, 'testing_review')).toHaveLength(0);
  // Decide later: the delivery waits on Today, and a batch cannot use it yet (lead, D1).
  await page.locator('.w-nav').getByRole('button', { name: 'Today', exact: true }).click();
  await expect(page.locator('.w-hero')).toContainText('Decide on this whey');
  await page.goto('/wise-trace-test/#/batch/new');
  await expect(page.locator('.b-tip')).toContainText('No whey is ready to use. Add it in Stock first.');
  await page.goto('/wise-trace-test/#/today');
  await page.locator('.w-hero .w-primary').click();
  await expect(page).toHaveURL(/#\/whey\//);
  await page.getByRole('radio', { name: 'Use it anyway' }).click();
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await page.getByLabel('Why is it fine to use?').fill('Supplier confirmed by phone');
  await save.click();
  await expect(page.getByRole('heading', { name: 'Ready to use' })).toBeVisible();
  const whey = actions(backend, 'receipt')[0];
  await page.goto('/wise-trace-test/#/work/' + whey.id);
  await expect(page.locator('.w-state')).toHaveText('Ready to use');
  await expect(page.getByText('A problem needs review')).toBeVisible();
});

test('fermentation shows its day and the daily kneading, nothing is added along the way, and finishing early asks first', async ({
  page,
  context,
}) => {
  test.setTimeout(150000);
  const start = new Date('2026-11-20T07:00:00Z');
  await page.clock.setFixedTime(start);
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  await startBatch(page);
  await finishPage(page, 'Move to Ferment');
  await expect(page.locator('.b-phase-head')).toContainText('Day 1 of ~7');
  // Kneading is today's job until it is done: on the batch, on Today and as a count on the Today tab.
  const kneading = page.locator('.b-card').filter({ hasText: 'Daily kneading' });
  await expect(kneading.locator('.b-today')).toHaveText('Not done yet today');
  await expect(kneading).toHaveClass(/b-card-due/);
  const batch = actions(backend, 'batch')[0];
  await page.goto('/wise-trace-test/#/today');
  await expect(page.locator('.w-due')).toContainText('Knead the batch');
  await expect(page.locator('.w-nav-count')).toHaveText('1');
  await page.locator('.w-due-row').click();
  await expect(page).toHaveURL(new RegExp(`#/batch/${batch.id}/ferment$`));
  await page.getByRole('button', { name: 'Done today' }).click();
  await expect(page.locator('.b-log li')).toHaveCount(1);
  await expect(kneading.locator('.b-today')).toHaveText('Done today');
  // Today: the batch shows where it is; finishing fermentation is not pushed as the next job, and kneading is done.
  await page.goto('/wise-trace-test/#/today');
  await expect(page.locator('.w-section').filter({ hasText: 'Batches under way' })).toContainText(
    'Ferment · Day 1 of ~7',
  );
  await expect(page.locator('.w-hero')).not.toContainText('Finish this step');
  await expect(page.locator('.w-due')).toHaveCount(0);
  await expect(page.locator('.w-nav-count')).toHaveCount(0);
  // pH and temperature can be noted any time while it ferments, with no limits yet.
  await page.goto('/wise-trace-test/#/batch/' + batch.id);
  const ph = page.locator('.b-card').filter({ hasText: 'Fermentation pH' });
  await ph.locator('input').fill('4.2');
  await ph.getByRole('button', { name: 'Save reading' }).click();
  await expect(ph.locator('.b-log li')).toContainText('4.2');
  // Nothing is added to a batch under way: the button is gone, and an old link opens the batch.
  await expect(page.getByRole('button', { name: 'Add whey or ingredients' })).toHaveCount(0);
  await page.goto(`/wise-trace-test/#/task/add/${batch.id}`);
  await expect(page).toHaveURL(new RegExp(`#/batch/${batch.id}`));
  expect(actions(backend, 'allocation')).toHaveLength(0);
  // Day 2: finishing is possible, but asks first and is not the main button.
  await page.clock.setFixedTime(new Date(start.getTime() + 30 * 3600000));
  await page.goto('/wise-trace-test/#/batch/' + batch.id);
  await page.reload();
  const move = page.getByRole('button', { name: 'Move to Dry' });
  await expect(move).toHaveClass(/w-secondary/);
  await move.click();
  await expect(page.getByText('This step usually takes about 7 days.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Move on anyway' })).toBeVisible();
  // Day 6.5: the batch is the next job again.
  await page.clock.setFixedTime(new Date(start.getTime() + 6.5 * 24 * 3600000));
  await page.goto('/wise-trace-test/#/today');
  await page.reload();
  await expect(page.locator('.w-hero')).toContainText('Batch 1');
  await page.locator('.w-hero .w-primary').click();
  await expect(page).toHaveURL(new RegExp(`#/batch/${batch.id}`));
});

test('leftover whey is finished, and packed pouches, batch and whey link to each other', async ({ page, context }) => {
  test.setTimeout(150000);
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  await page.goto('/wise-trace-test/#/prepare?section=materials');
  await addMaterial(page, /^Bags/, '100');
  await addMaterial(page, /^Labels/, '100');
  await startBatch(page);
  const whey = actions(backend, 'receipt')[0].id;
  const batch = actions(backend, 'batch')[0].id;
  for (const step of ['Move to Ferment', 'Move to Dry', 'Move to Pack', 'Ground and sieved'])
    await finishPage(page, step);
  await page.getByRole('textbox', { name: /^How many pouches/ }).fill('10');
  for (const group of await page.locator('.b-card [role="radiogroup"]').all())
    if (!(await group.locator('[aria-checked="true"]').count())) await group.locator('[role="radio"]').first().click();
  const reason = page.getByLabel('Explain the difference');
  if (await reason.count()) await reason.fill('Test batch dried more than usual');
  await page.getByRole('button', { name: 'Pack 10' }).click();
  await expect(page.locator('.b-inputs')).toContainText('10 ×');
  const pack = actions(backend, 'packaging')[0].id;
  // Records link both ways: pouches -> batch -> whey.
  await page.goto('/wise-trace-test/#/work/' + pack);
  await page.locator('.w-link-row').first().click();
  await expect(page).toHaveURL(new RegExp(batch));
  await expect(page.locator('.w-card').filter({ hasText: 'Linked records' })).toContainText('Packed into');
  await page.locator('.w-link-row').filter({ hasText: 'Whey' }).click();
  await expect(page).toHaveURL(new RegExp(whey));
  // The 80 kg left over is finished as animal feed.
  await page.getByRole('button', { name: 'Finish this delivery' }).click();
  await expect(page.locator('.s-step')).toContainText('80 kg left');
  await page.getByRole('radio', { name: /Animal feed/ }).click();
  await page.getByRole('button', { name: 'Finish the delivery' }).click();
  await expect(page.getByRole('heading', { name: 'Delivery finished' })).toBeVisible();
  await page.goto('/wise-trace-test/#/work/' + whey);
  await expect(page.locator('.w-state')).toHaveText('Closed');
  expect(actions(backend, 'material_disposition')).toHaveLength(1);
});

test('on a small phone the save button clears the menu bar, and a reading can be marked not measured', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await page.goto('/wise-trace-test/#/receive');
  const save = page.getByRole('button', { name: 'Save delivery' });
  await save.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(
    await save.evaluate((b) => {
      const nav = document.querySelector('.w-nav')!.getBoundingClientRect();
      return b.getBoundingClientRect().bottom <= nav.top + 1;
    }),
  ).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // No pH meter today: say so instead of inventing a number. The delivery then waits for a decision.
  await receive(page, { navigate: false, ph: null, age: /Last night/ });
  await expect(page.getByRole('heading', { name: 'Outside the limits' })).toBeVisible();
  await expect(page.locator('.b-outcome')).toContainText('pH was not measured');
});

test('jars from a batch with an open problem wait for review, and enter stock once it is fixed', async ({
  page,
  context,
}) => {
  test.setTimeout(150000);
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  await page.goto('/wise-trace-test/#/prepare?section=materials');
  await addMaterial(page, /^Bags/, '100');
  await addMaterial(page, /^Labels/, '100');
  await startBatch(page);
  const batch = actions(backend, 'batch')[0].id;
  for (const step of ['Move to Ferment', 'Move to Dry']) await finishPage(page, step);
  // Too hot: a minor problem. It does not stop the batch (lead, D3).
  await page.getByRole('textbox', { name: /^Drying inspection/ }).fill('60');
  await page.getByRole('button', { name: 'Save reading' }).click();
  await expect(page.locator('.b-badge').filter({ hasText: 'Needs fixing' })).toBeVisible();
  for (const step of ['Move to Pack', 'Ground and sieved']) await finishPage(page, step);
  await page.getByRole('textbox', { name: /^How many pouches/ }).fill('10');
  for (const group of await page.locator('.b-card [role="radiogroup"]').all())
    if (!(await group.locator('[aria-checked="true"]').count())) await group.locator('[role="radio"]').first().click();
  await page.getByRole('button', { name: 'Pack 10' }).click();
  await expect(page.locator('.b-inputs').getByRole('button', { name: 'Review packed kishk' })).toBeVisible();
  const pack = actions(backend, 'packaging')[0].id;
  expect(actions(backend, 'testing_review').filter((r) => r.payload.lot_id === pack)).toHaveLength(0);
  // Today leads with the problem in plain words, counted at the top, and opens the page where it is fixed.
  await page.goto('/wise-trace-test/#/today');
  await expect(page.locator('.w-fix')).toContainText('Batch 1');
  await expect(page.locator('.w-fix')).toContainText('Drying inspection: 60 °C, safe 10–50 °C');
  await expect(page.locator('.w-tile').filter({ hasText: 'Needs fixing' }).locator('.w-tile-num')).toHaveText('1');
  await page.getByRole('button', { name: 'Fix it' }).click();
  await expect(page).toHaveURL(new RegExp(`#/batch/${batch}/dry$`));
  // In stock but waiting: jars can only be written off, not handed out.
  await page.goto('/wise-trace-test/#/stock');
  const card = page.locator('.b-card').filter({ hasText: 'Waiting for review' });
  await expect(card.locator('.b-reasons button')).toHaveText(['Damaged or lost']);
  // Fix the drying problem where it happened, then review the jars.
  await page.goto(`/wise-trace-test/#/batch/${batch}/dry`);
  await page.getByRole('button', { name: 'Moved it' }).click();
  await page.getByRole('textbox', { name: /^Drying inspection/ }).fill('30');
  await page.getByRole('button', { name: 'Save reading' }).click();
  await expect(page.locator('.b-badge').filter({ hasText: 'Needs fixing' })).toHaveCount(0);
  await page.goto('/wise-trace-test/#/review/' + pack);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Decision saved' })).toBeVisible();
  await page.goto('/wise-trace-test/#/stock');
  await expect(
    page
      .locator('.b-card')
      .filter({ has: page.locator('.b-stock-big') })
      .filter({ hasText: 'In stock' }),
  ).toBeVisible();
});

test('materials are received into stock with supplier, expiry, price and a check, and production only uses them', async ({
  page,
  context,
}) => {
  test.setTimeout(150000);
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  await page.goto('/wise-trace-test/#/stock');
  await page.getByRole('button', { name: 'Receive items' }).click();
  await expect(page).toHaveURL(/#\/prepare\?section=materials/);
  await addMaterial(page, /^Bulgur/, '25', { price: '30' });
  await addMaterial(page, /^Labels/, '200', { expiry: '', price: '8' });
  await expect(page.getByRole('button', { name: /^Bulgur/ })).toContainText('25 kg in stock');
  expect(actions(backend, 'receipt').at(-2)!.payload).toMatchObject({
    type: 'ingredient',
    facts: { expiry_date: '2027-12-31', price_total: 30, currency: 'USD', decision: 'accepted' },
  });
  // Something not in the list joins it.
  await page.getByRole('button', { name: /^Something else/ }).click();
  await page.getByLabel('What is it called?').fill('Lids');
  await page.getByRole('button', { name: /^Other packing item/ }).click();
  await page.getByLabel('How much arrived?').fill('50');
  await page.locator('.r-suppliers').getByRole('button', { name: 'Village shop', exact: true }).click();
  await page.getByLabel('Price paid for all of it').fill('5');
  await page.locator('.m-group').filter({ hasText: 'Check it before' }).getByRole('button', { name: 'All OK' }).click();
  await page.getByRole('button', { name: 'Accept and add to stock' }).click();
  await expect(page.getByRole('button', { name: /^Lids/ })).toContainText('50 pieces in stock');
  expect(actions(backend, 'receipt').at(-1)!.payload).toMatchObject({
    type: 'packaging_material',
    facts: { name: 'Lids', container: false },
  });
  // A delivery that fails its check is recorded with why, and never reaches stock.
  await page.getByRole('button', { name: /^Bulgur/ }).click();
  await page.getByLabel('How much arrived?').fill('10');
  await page.locator('.m-form input[type=date]').fill('2027-06-30');
  await page.getByLabel('Price paid for all of it').fill('12');
  const checks = page.locator('.m-group').filter({ hasText: 'Check it before' }).locator('input[type=checkbox]');
  await checks.nth(0).check();
  await expect(page.getByRole('button', { name: 'Reject this delivery' })).toBeDisabled();
  await page.getByLabel('What was wrong with it?').fill('Wet sacks');
  await page.getByRole('button', { name: 'Reject this delivery' }).click();
  await expect(page.getByRole('status')).toContainText('Rejected: 10 kg Bulgur');
  await expect(page.getByRole('button', { name: /^Bulgur/ })).toContainText('25 kg in stock');
  expect(actions(backend, 'receipt').at(-1)!.payload).toMatchObject({
    facts: { decision: 'rejected', decision_reason: 'Wet sacks' },
  });
  // A new batch lists the usual ingredients; salt is not in stock, so it points to Stock and comes back.
  await page.goto('/wise-trace-test/#/batch/new');
  await expect(page.locator('.b-ratio')).toHaveCount(0);
  // Hygiene ticks stay through a reload and a trip away from the page, until the batch is started.
  const boxes = page.locator('.b-ticks input[type=checkbox]');
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.reload();
  await expect(boxes.nth(0)).toBeChecked();
  await expect(boxes.nth(1)).toBeChecked();
  await expect(boxes.nth(2)).not.toBeChecked();
  const salt = page.locator('.b-missing').filter({ hasText: 'Salt' });
  await expect(salt.locator('.b-missing-tip')).toContainText('Add it in Stock first.');
  await salt.getByRole('button', { name: 'Go to Stock' }).click();
  await expect(page).toHaveURL(/#\/stock/);
  await page.getByRole('button', { name: 'Receive items' }).click();
  await addMaterial(page, /^Salt/, '3', { price: '2' });
  await page.goto('/wise-trace-test/#/batch/new');
  await expect(boxes.nth(0)).toBeChecked();
  await expect(boxes.nth(1)).toBeChecked();
  await page.getByRole('button', { name: 'All OK', exact: true }).click();
  await page.getByRole('textbox', { name: /^Whey/ }).first().fill('40');
  await page.getByRole('textbox', { name: /^Bulgur/ }).fill('10');
  await page.getByRole('textbox', { name: /^Salt/ }).fill('1');
  await expect(page.locator('.b-ratio')).toContainText('4 : 1');
  await page.getByRole('button', { name: 'Start batch' }).click();
  await expect(page).toHaveURL(/#\/batch\/(?!new)[\w-]+$/);
  expect(actions(backend, 'batch')[0].payload.allocations).toHaveLength(3);
  // The batch shows what its bulgur and salt cost.
  await expect(page.locator('.b-cost')).toContainText('$12.67');
  // The next batch starts its hygiene check afresh.
  await page.goto('/wise-trace-test/#/batch/new');
  await expect(page.locator('.b-ticks input[type=checkbox]:checked')).toHaveCount(0);
  // Stock shows what is left of each, what was spent and what the stock is worth.
  await page.goto('/wise-trace-test/#/stock');
  await expect(
    page.locator('#stock-ingredients .m-row').filter({ hasText: 'Bulgur' }).locator('.m-row-amount b'),
  ).toHaveText('15');
  await expect(
    page.locator('#stock-ingredients .m-row').filter({ hasText: 'Salt' }).locator('.m-row-amount b'),
  ).toHaveText('2');
  const purchases = page.locator('#stock-purchases');
  await expect(purchases.locator('.m-money dd').first()).toContainText('$45');
  await expect(purchases.locator('.m-purchase-rejected')).toHaveCount(1);
  // Counting again lowers it from the oldest delivery.
  const labels = page.locator('#stock-packing .m-row').filter({ hasText: 'Labels' });
  await labels.getByRole('button', { name: 'Count again: Labels' }).click();
  await labels.getByLabel('How much is there now?').fill('180');
  await labels.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(labels.getByRole('status')).toHaveText('Saved. 180 pieces left.');
  await expect(labels.locator('.m-row-amount b')).toHaveText('180');
  expect(actions(backend, 'material_disposition').at(-1)!.payload).toMatchObject({
    kind: 'measurement_difference',
    quantity: 20,
    close_lot: false,
  });
  // Labels are never offered as what jars are packed in.
  await expect(page.locator('#stock-packing .m-row').filter({ hasText: 'Empty jars' })).toContainText('None in stock');
});

test('an item past its use-by date is not used and can be thrown away', async ({ page, context }) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await page.clock.setFixedTime(new Date('2026-12-10T08:00:00+02:00'));
  await page.goto('/wise-trace-test/#/prepare?section=materials');
  await page.reload();
  await addMaterial(page, /^Salt/, '2', { expiry: '2026-12-12', price: '1' });
  await page.goto('/wise-trace-test/#/stock');
  const salt = page.locator('#stock-ingredients .m-row').filter({ hasText: 'Salt' });
  await expect(salt.locator('.m-expiry')).toContainText('Use by');
  await page.clock.setFixedTime(new Date('2026-12-14T08:00:00+02:00'));
  await page.reload();
  await expect(salt).toContainText('Past use-by');
  await salt.getByRole('button', { name: 'Throw it away' }).click();
  await expect(salt.locator('.m-expired')).toHaveCount(0);
  expect(actions(backend, 'material_disposition').at(-1)!.payload).toMatchObject({
    kind: 'disposed',
    quantity: 2,
    close_lot: true,
  });
});
