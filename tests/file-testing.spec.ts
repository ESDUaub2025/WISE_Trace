import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const endpoint = 'https://script.google.com/macros/s/wise-test-stub/exec';
const mode = 'username-only-v2';
type RecordEntry = { id: string; value: unknown; createdBy: string; updatedBy: string };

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

async function receive(page: Page, navigate = true) {
  if (navigate) await page.goto('/wise-trace-test/#/task/receive/');
  for (let i = 0; i < 20; i++) {
    // Saving a delivery no longer forces the decision: it offers it.
    if (await page.locator('.s-done').count()) {
      await expect(page.locator('.s-done')).toContainText('Only accepted whey can be used to make kishk');
      await page.getByRole('button', { name: 'Decide now', exact: true }).click();
      await expect(page.locator('#s-step-title')).toHaveText('Can this whey be used for kishk?');
      return;
    }
    const heading = page.locator('#s-step-title');
    const title = await heading.innerText();
    if (title === 'Can this whey be used for kishk?') return;
    if (title === 'How much whey?') await page.locator('.s-step input[inputmode="decimal"]').fill('120');
    else if (title === 'When was the whey made?')
      await page.getByRole('radio', { name: /Within the last 6 hours/ }).click();
    else if (title === 'Pasteurized milk?') await page.getByRole('radio', { name: 'Yes', exact: true }).click();
    else if (title === 'Milk from') await page.getByRole('radio', { name: 'Cow', exact: true }).click();
    else if (title === 'How it came') await page.getByRole('radio', { name: 'Supplier vehicle', exact: true }).click();
    else if (title === 'Container') await page.getByRole('radio', { name: 'Food-grade drum', exact: true }).click();
    else if (title.includes('readings') || title.includes('Readings')) {
      await page.locator('.s-step input[inputmode="decimal"]').nth(0).fill('5.2');
      await page.locator('.s-step input[inputmode="decimal"]').nth(1).fill('6');
    }
    const button = page.locator('.s-step-foot .s-primary');
    await expect(button).toBeEnabled();
    await button.click();
    await expect(page.locator('#s-step-title, .s-done h1').first()).not.toHaveText(title);
  }
  throw new Error('Receiving never reached the decision');
}

async function accept(page: Page) {
  await page.getByRole('radio', { name: 'Accept', exact: true }).check();
  await page.getByLabel('Note (optional)').fill('Readings checked for this test delivery');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Decision saved' })).toBeVisible();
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
  await expect(page.locator('.w-nav button')).toHaveCount(3);
  await expect(page.getByText('Rima Haddad', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Organization', { exact: true })).toHaveCount(0);
  await addSupplier(page);
  await receive(page);
  await accept(page);
  await expect.poll(() => backend.records().length).toBe(3);
  await page.goto('/wise-trace-test/#/task/receive/');
  if ((await page.locator('#s-step-title').innerText()).includes('Same as usual'))
    await page.locator('.s-step-foot .s-primary').click();
  await expect(page.locator('.s-step input[inputmode="decimal"]')).toHaveValue('');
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

test('a first supplier can be added inside receiving and returns to the same job', async ({ page, context }) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice', '#/task/receive/');
  await page.locator('.s-step-foot .s-primary').click();
  await page.getByLabel('Supplier name', { exact: true }).fill('Valley Dairy');
  await page.getByRole('button', { name: 'Save and return to the job' }).click();
  await expect(page).toHaveURL(/#\/task\/receive\//);
  await expect(page.getByRole('heading', { name: 'How much whey?' })).toBeVisible();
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

test('receiving, batch checks, packaging, review and sale form a complete guided journey', async ({
  page,
  context,
}) => {
  test.setTimeout(120000);
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  await accept(page);
  await page.goto('/wise-trace-test/#/task/batch/');
  await expect(page.getByRole('heading', { name: 'How much whey goes in?' })).toBeVisible();
  await page.locator('.s-step input[inputmode="decimal"]').fill('40');
  await page.locator('.s-step-foot .s-primary').click();
  // No bulgur or salt is recorded yet: the person is told, and may start without them.
  await expect(page.getByRole('heading', { name: 'Other ingredients' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add ingredients', exact: true })).toBeVisible();
  await page.locator('.s-step-foot .s-primary').click();
  await expect(page.getByRole('heading', { name: 'Kishk started' })).toBeVisible();
  const records = backend.records() as {
    value: { envelope: { action: string; id: string; payload: Record<string, unknown> } };
  }[];
  const batch = records.find((r) => r.value.envelope.action === 'batch')!.value.envelope;
  expect(batch.payload.allocations).toHaveLength(1);
  expect(records.filter((r) => r.value.envelope.action === 'allocation')).toHaveLength(0);
  await page.goto('/wise-trace-test/#/work/' + batch.id);
  await expect(page.getByText('40 kg', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'out/worker-revamp/batch-desktop.png', fullPage: true });
  await expect(page.locator('table')).toHaveCount(0);
  await page.getByRole('button', { name: 'Record a check', exact: true }).click();
  await page.getByRole('button', { name: 'Everything OK', exact: true }).click();
  await expect(page.locator('.s-done')).toBeVisible();
  for (let i = 0; i < 5; i++) {
    await page.goto('/wise-trace-test/#/work/' + batch.id);
    const check = page.getByRole('button', { name: 'Record a check', exact: true });
    if (await check.count()) {
      await check.click();
      // A reading (drying) or a one-tap record (daily kneading).
      if (await page.locator('.s-step input[inputmode="decimal"]').count())
        await page.locator('.s-step input[inputmode="decimal"]').fill('24.3');
      await page.locator('.s-step-foot .s-primary').click();
      await expect(page.locator('.s-done')).toBeVisible();
      await page.goto('/wise-trace-test/#/work/' + batch.id);
    }
    await page.getByRole('button', { name: 'Finish this step', exact: true }).click();
    // Finishing fermentation on its first day is allowed, with a warning-coloured button.
    await page.locator('.s-step-foot .s-primary, .s-step-foot .s-warning').first().click();
    await expect(page.locator('.s-done')).toBeVisible();
  }
  await page.goto('/wise-trace-test/#/work/' + batch.id);
  await page.getByRole('button', { name: 'Pack kishk', exact: true }).click();
  await page.getByRole('button', { name: 'Add materials', exact: true }).click();
  await page.getByLabel('What is the material called?').fill('Empty kraft pouches');
  await page.getByLabel('Quantity', { exact: true }).fill('100');
  await page.getByRole('button', { name: 'Save and return to the job' }).click();
  for (let i = 0; i < 8; i++) {
    if (await page.locator('.s-done').count()) break;
    const title = await page.locator('#s-step-title').innerText();
    if (title === 'Pouch type') await page.getByRole('radio', { name: 'Kraft', exact: true }).click();
    if (title === 'Size of each pouch') await page.getByRole('radio', { name: '500 g', exact: true }).click();
    if (title === 'How many pouches?') await page.locator('input[inputmode="decimal"]').fill('10');
    await page.locator('.s-step-foot .s-primary').click();
    await expect.poll(() => page.locator('#s-step-title').allTextContents()).not.toEqual([title]);
  }
  await expect(page.locator('.s-done')).toBeVisible();
  const packaging = (backend.records() as typeof records).find((r) => r.value.envelope.action === 'packaging')!.value
    .envelope;
  await page.goto('/wise-trace-test/#/review/' + packaging.id);
  await page.getByLabel('Note (optional)').fill('Checked all sample records for testing');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Decision saved' })).toBeVisible();
  await page.goto('/wise-trace-test/#/task/sell/' + packaging.id);
  for (let i = 0; i < 10; i++) {
    if (await page.locator('.s-done').count()) break;
    const title = await page.locator('#s-step-title').innerText();
    if (title === 'How many pouches?') await page.locator('input[inputmode="decimal"]').fill('2');
    if (title === 'Price per pouch') await page.locator('input[inputmode="decimal"]').fill('5');
    if (title === 'Currency') await page.getByRole('radio', { name: 'US dollars', exact: true }).click();
    await page.locator('.s-step-foot .s-primary').click();
    await expect.poll(() => page.locator('#s-step-title').allTextContents()).not.toEqual([title]);
  }
  await expect(page.locator('.s-done')).toBeVisible();
  await page.goto('/wise-trace-test/#/work/' + packaging.id);
  await expect(page.getByText('8 Pouches', { exact: true })).toBeVisible();
  await page.getByText('History', { exact: true }).click();
  await expect(page.locator('.w-timeline')).not.toContainText('undefined');
  await expect(page.locator('.w-timeline')).toContainText('10 USD');
  await page.screenshot({ path: 'out/worker-revamp/stock-history.png', fullPage: true });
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
  await accept(page);
  await page.goto('/wise-trace-test/#/work');
  await page.locator('.w-lot-row').first().click();
  await expect(page.locator('details').first()).not.toHaveAttribute('open');
  await page.getByText('History', { exact: true }).click();
  await expect(page.locator('.w-timeline')).toContainText('Readings checked');
  await expect(page.locator('.w-timeline')).not.toContainText('equipment_id');
  await page.getByRole('button', { name: 'Your account', exact: true }).click();
  await page.getByRole('button', { name: 'العربية', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('.w-nav button')).toHaveCount(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(
    await page
      .locator('.w-header button,.w-nav button,.w-test button')
      .evaluateAll((buttons) => buttons.every((button) => button.getBoundingClientRect().height >= 48)),
  ).toBe(true);
  await page.screenshot({ path: 'out/worker-revamp/arabic-mobile.png', fullPage: true });
});

test('offline receiving stays on the device and sends once when reconnected', async ({ page, context }) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await page.goto('/wise-trace-test/#/task/receive/');
  await expect(page.locator('#s-step-title')).toBeVisible();
  await context.setOffline(true);
  await receive(page, false);
  await accept(page);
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
  await accept(page);
  await page.goto('/wise-trace-test/#/task/batch/');
  await page.locator('input[inputmode="decimal"]').fill('40');
  const entry = backend
    .records()
    .find((r) => (r.value as { envelope: { action: string } }).envelope.action === 'receipt')!;
  const envelope = (entry.value as { envelope: Record<string, unknown> }).envelope;
  const id = crypto.randomUUID();
  backend.records().push({
    id,
    createdBy: 'alice',
    updatedBy: 'alice',
    value: {
      kind: 'wise-action',
      envelope: {
        ...envelope,
        id,
        action: 'batch',
        payload: { allocations: [{ input_lot_id: entry.id, quantity: 100, unit: 'kg' }] },
      },
    },
  });
  await page.locator('.s-step-foot .s-primary').click();
  await page.locator('.s-step-foot .s-primary').click();
  await expect(page.locator('.s-error').first()).toHaveText('Allocation exceeds available stock.');
  await expect(page.locator('.s-done')).toHaveCount(0);
  expect(backend.records()).toHaveLength(4);
  // The refused record is removed at once: nothing is left to clean up, and the person corrects the amount here.
  await expect(page.locator('.w-conflict')).toHaveCount(0);
  await page.goBack();
  await page.locator('input[inputmode="decimal"]').fill('20');
  await page.locator('.s-step-foot .s-primary').click();
  await page.locator('.s-step-foot .s-primary').click();
  await expect(page.getByRole('heading', { name: 'Kishk started' })).toBeVisible();
  expect(backend.records()).toHaveLength(5);
});

test('an older refused record never makes a later save look failed or get entered twice', async ({ page, context }) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  await accept(page);
  await page.goto('/wise-trace-test/#/task/batch/');
  await page.locator('input[inputmode="decimal"]').fill('40');
  await page.locator('.s-step-foot .s-primary').click();
  await page.locator('.s-step-foot .s-primary').click();
  await expect(page.getByRole('heading', { name: 'Kishk started' })).toBeVisible();
  const batch = (backend.records() as { id: string; value: { envelope: { action: string } } }[]).find(
    (r) => r.value.envelope.action === 'batch',
  )!;
  // Finishing the step before its required check is refused with the reason for that step.
  await page.goto('/wise-trace-test/#/task/stage/' + batch.id);
  await page.locator('.s-step-foot .s-primary').click();
  await expect(page.locator('.s-error')).toHaveText('Record the required check for this step before moving on.');
  // The check recorded next is saved once and shown as saved.
  await page.goto('/wise-trace-test/#/task/check/' + batch.id + '/hygiene');
  await page.getByRole('button', { name: 'Everything OK', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Check saved' })).toBeVisible();
  expect(
    (backend.records() as { value: { envelope: { action: string } } }[]).filter(
      (r) => r.value.envelope.action === 'checkpoint',
    ),
  ).toHaveLength(1);
});

test('wrong numbers are refused where they are typed, and Back returns one question', async ({ page, context }) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await page.goto('/wise-trace-test/#/task/receive/');
  const number = page.locator('.s-step input[inputmode="decimal"]');
  const next = page.locator('.s-step-foot .s-primary');
  await number.fill('0');
  await expect(page.locator('.s-error')).toHaveText('Enter an amount above zero.');
  await expect(next).toBeDisabled();
  await number.fill('120');
  await next.click();
  await expect(page.locator('#s-step-title')).toHaveText('When was the whey made?');
  // The age is a choice now, never pre-filled.
  await expect(next).toBeDisabled();
  await page.getByRole('radio', { name: /This morning/ }).click();
  await next.click();
  await expect(page.getByRole('heading', { name: 'Pasteurized milk?' })).toBeVisible();
  await page.goBack();
  await expect(page.locator('#s-step-title')).toHaveText('When was the whey made?');
  await expect(page.getByRole('radio', { name: /This morning/ })).toHaveAttribute('aria-checked', 'true');
  await page.reload();
  await expect(page.locator('#s-step-title')).toHaveText('When was the whey made?');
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

test('leaving an unfinished task asks before dropping the answers', async ({ page, context }) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await page.goto('/wise-trace-test/#/task/receive/');
  await page.locator('input[inputmode="decimal"]').fill('40');
  await page.locator('.w-nav').getByRole('button', { name: 'My work', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Leave this job?' })).toBeVisible();
  await page.getByRole('button', { name: 'Keep working', exact: true }).click();
  await expect(page.locator('input[inputmode="decimal"]')).toHaveValue('40');
  await page.reload();
  await expect(page.locator('input[inputmode="decimal"]')).toHaveValue('40');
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

test('the hygiene list is ticked item by item, and a step explains itself without a dead button', async ({
  page,
  context,
}) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  await accept(page);
  await page.goto('/wise-trace-test/#/task/batch/');
  await page.locator('input[inputmode="decimal"]').fill('40');
  await page.locator('.s-step-foot .s-primary').click();
  await page.locator('.s-step-foot .s-primary').click();
  await page.getByRole('button', { name: /Do the check/ }).click();
  const boxes = page.locator('.s-step input[type="checkbox"]');
  await expect(boxes).toHaveCount(6);
  await expect(page.locator('.s-step input[type="checkbox"]:checked')).toHaveCount(0);
  // Ticking only some items turns the save into a report of what was not OK.
  await boxes.nth(0).check();
  await expect(page.getByRole('button', { name: 'Save with problems', exact: true })).toBeVisible();
  for (let i = 1; i < 6; i++) await boxes.nth(i).check();
  await page.getByRole('button', { name: 'Everything OK', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Check saved' })).toBeVisible();
  await page.getByRole('button', { name: /Move to the next step/ }).click();
  await expect(page.locator('.s-step')).toContainText('Clean and prepare the area');
  await expect(page.locator('.s-step')).toContainText('There is no timer');
  await page.locator('.s-step-foot .s-primary').click();
  await expect(page.getByRole('heading', { name: 'Now: Mixing' })).toBeVisible();
  await expect(page.locator('.s-done')).toContainText('Mix the whey with the bulgur and salt');
  // Mixing is a same-day step, so the flow offers to go straight on (tester feedback).
  await expect(page.getByRole('button', { name: /Move to the next step/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Home', exact: true })).toBeVisible();
});

test('numbers typed on a phone keyboard are read correctly, and abandoned answers never carry over', async ({
  page,
  context,
}) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await page.goto('/wise-trace-test/#/task/receive/');
  const box = page.locator('.s-step input[inputmode="decimal"]');
  const next = page.locator('.s-step-foot .s-primary');
  // A decimal comma used to lose its comma: "12,5" was saved as 125.
  await box.fill('12,5');
  await expect(page.locator('.s-read-as')).toHaveText('Saved as 12.5 kg');
  // Arabic-Indic digits used to leave the box empty with no message.
  await box.fill('١٢٠');
  await expect(page.locator('.s-read-as')).toHaveText('Saved as 120 kg');
  await expect(next).toBeEnabled();
  await box.fill('abc');
  await expect(page.locator('.s-error')).toHaveText('Enter a number.');
  await expect(next).toBeDisabled();
  // Leaving the job says the answers are not saved: the next delivery must start empty.
  await box.fill('77');
  await page.locator('.w-nav').getByRole('button', { name: 'My work', exact: true }).click();
  await page.getByRole('button', { name: 'Leave job', exact: true }).click();
  await page.goto('/wise-trace-test/#/task/receive/');
  await expect(box).toHaveValue('');
  await receive(page, false);
  await accept(page);
  // Starting a batch no longer pre-fills the whole delivery; using all of it is one deliberate tap.
  await page.goto('/wise-trace-test/#/task/batch/');
  await expect(box).toHaveValue('');
  await expect(next).toBeDisabled();
  await page.getByRole('button', { name: 'Use all of it: 120 kg' }).click();
  await expect(box).toHaveValue('120');
});

test('a delivery can be decided later, and out-of-limit whey is accepted only with a reason and then flagged', async ({
  page,
  context,
}) => {
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  // Decide later: the delivery waits on Today.
  await receive(page);
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Leave job', exact: true }).click();
  await page.goto('/wise-trace-test/#/today');
  await expect(page.locator('.w-hero')).toContainText('Decide on this whey');
  await page.locator('.w-hero .w-primary').click();
  // A plain accept needs no typing.
  await page.getByRole('radio', { name: 'Accept', exact: true }).check();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  // A delivery with a high pH: the screen says what is wrong and asks why it is accepted anyway.
  await page.goto('/wise-trace-test/#/task/receive/');
  if ((await page.locator('#s-step-title').innerText()).includes('Same as usual'))
    await page.locator('.s-step-foot .s-primary').click();
  await page.locator('.s-step input[inputmode="decimal"]').fill('50');
  for (let i = 0; i < 8; i++) {
    if (await page.locator('.s-done').count()) break;
    const title = await page.locator('#s-step-title').innerText();
    if (title === 'When was the whey made?') await page.getByRole('radio', { name: /Within the last 6 hours/ }).click();
    if (title.includes('readings')) {
      await page.locator('.s-step input[inputmode="decimal"]').nth(0).fill('7.5');
      await page.locator('.s-step input[inputmode="decimal"]').nth(1).fill('6');
    }
    await page.locator('.s-step-foot .s-primary').click();
    await page.waitForTimeout(150);
  }
  await page.getByRole('button', { name: 'Decide now', exact: true }).click();
  await expect(page.locator('.s-banner')).toContainText('pH 7.5');
  await page.getByRole('radio', { name: 'Accept', exact: true }).check();
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await page
    .getByLabel('Why are you accepting it anyway? (required, kept for review)')
    .fill('Supplier confirmed by phone');
  await save.click();
  await expect(page.locator('.s-done')).toContainText('flagged for review');
  const whey = (backend.records() as { id: string; value: { envelope: { action: string } } }[])
    .filter((r) => r.value.envelope.action === 'receipt')
    .at(-1)!;
  await page.goto('/wise-trace-test/#/work/' + whey.id);
  await expect(page.locator('.w-state')).toHaveText('Ready to use');
  await expect(page.getByText('A problem needs review')).toBeVisible();
});

test('kishk steps: same-day steps chain on, long steps show their day, and whey can be added along the way', async ({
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
  // With no accepted whey, "Make kishk" still exists and leads to the delivery waiting for a decision.
  await receive(page);
  await page.goto('/wise-trace-test/#/task/batch/');
  await expect(page.locator('.s-step')).toContainText('A delivery is waiting for a decision');
  await page.locator('.s-step-foot .s-primary').click();
  await accept(page);
  await page.goto('/wise-trace-test/#/task/batch/');
  await page.locator('.s-step input[inputmode="decimal"]').fill('40');
  await page.locator('.s-step-foot .s-primary').click();
  await page.locator('.s-step-foot .s-primary').click();
  await page.getByRole('button', { name: /Do the check/ }).click();
  for (const box of await page.locator('.s-step input[type=checkbox]').all()) await box.check();
  await page.getByRole('button', { name: 'Everything OK', exact: true }).click();
  await page.getByRole('button', { name: /Move to the next step/ }).click();
  await page.getByRole('button', { name: 'Start Mixing', exact: true }).click();
  // Mixing is a same-day step: the flow goes straight on.
  await expect(page.getByRole('heading', { name: 'Now: Mixing' })).toBeVisible();
  await page.getByRole('button', { name: /Move to the next step/ }).click();
  await page.getByRole('button', { name: 'Start Fermentation', exact: true }).click();
  // Fermentation takes days: no "move on" button, but today's kneading is offered.
  await expect(page.locator('.s-done')).toContainText('Knead it once a day');
  await expect(page.getByRole('button', { name: /Move to the next step/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Do the check/ }).click();
  await expect(page.locator('#s-step-title')).toHaveText('Daily kneading');
  await page.getByRole('button', { name: 'Everything OK', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Check saved' })).toBeVisible();
  // Today: the batch is in progress, and finishing fermentation is not pushed as the next job.
  await page.goto('/wise-trace-test/#/today');
  await expect(page.locator('.w-section').filter({ hasText: 'In progress' })).toContainText(
    'Fermentation · day 1 of about 7',
  );
  await expect(page.locator('.w-hero')).not.toContainText('Finish this step');
  // Whey can be added to the batch while it ferments.
  const batch = (backend.records() as { id: string; value: { envelope: { action: string } } }[]).find(
    (r) => r.value.envelope.action === 'batch',
  )!;
  await page.goto('/wise-trace-test/#/work/' + batch.id);
  await page.getByRole('button', { name: 'Add whey or ingredients' }).click();
  await page.locator('.s-step-foot .s-primary').click();
  await page.locator('.s-step input[inputmode="decimal"]').fill('10');
  await page.getByRole('button', { name: 'Add to this batch' }).click();
  await expect(page.getByRole('heading', { name: 'Added to the batch' })).toBeVisible();
  expect(
    (backend.records() as { value: { envelope: { action: string; payload: Record<string, unknown> } } }[])
      .filter((r) => r.value.envelope.action === 'allocation')
      .map((r) => r.value.envelope.payload.quantity),
  ).toEqual([10]);
  // Finishing on day 2 is allowed but warned; on day 7 it is the next job.
  await page.clock.setFixedTime(new Date(start.getTime() + 30 * 3600000));
  await page.goto('/wise-trace-test/#/task/stage/' + batch.id);
  await page.reload();
  await expect(page.locator('.s-step')).toContainText('This step usually takes longer');
  await page.clock.setFixedTime(new Date(start.getTime() + 6.5 * 24 * 3600000));
  await page.goto('/wise-trace-test/#/today');
  await page.reload();
  await expect(page.locator('.w-hero')).toContainText(/Finish this step|Record a check/);
});

test('stock can be closed out: leftover whey is finished, pouches can be given or lost, and records link to each other', async ({
  page,
  context,
}) => {
  test.setTimeout(150000);
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await receive(page);
  await accept(page);
  type Rec = { id: string; value: { envelope: { action: string; payload: Record<string, unknown> } } };
  const all = () => backend.records() as Rec[];
  const whey = all().find((r) => r.value.envelope.action === 'receipt')!.id;
  // Make kishk with part of the whey and take it to packing.
  await page.goto('/wise-trace-test/#/task/batch/');
  await page.locator('.s-step input[inputmode="decimal"]').fill('40');
  await page.locator('.s-step-foot .s-primary').click();
  await page.locator('.s-step-foot .s-primary').click();
  await expect(page.getByRole('heading', { name: 'Kishk started' })).toBeVisible();
  const batch = all().find((r) => r.value.envelope.action === 'batch')!.id;
  await page.goto(`/wise-trace-test/#/task/check/${batch}/hygiene`);
  for (const box of await page.locator('.s-step input[type=checkbox]').all()) await box.check();
  await page.getByRole('button', { name: 'Everything OK', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Check saved' })).toBeVisible();
  for (let i = 0; i < 10; i++) {
    await page.goto('/wise-trace-test/#/work/' + batch);
    // Do a check that is due first; otherwise finish the step (or pack at the end).
    const buttons = page.locator('.w-actions-stack button');
    const check = buttons.filter({ hasText: /Record a check|Pack kishk/ });
    const next = (await check.count()) ? check.first() : buttons.filter({ hasText: 'Finish this step' }).first();
    const label = await next.innerText();
    if (/Pack kishk/.test(label)) break;
    await next.click();
    await page.locator('#s-step-title').waitFor();
    if (/Record a check/.test(label)) {
      const n = page.locator('.s-step input[inputmode="decimal"]');
      if (await n.count()) await n.fill('30');
      else await page.getByRole('button', { name: 'Everything OK', exact: true }).click();
      if (await n.count()) await page.locator('.s-step-foot .s-primary').click();
    } else await page.locator('.s-step-foot .s-primary, .s-step-foot .s-warning').first().click();
    await expect(page.locator('.s-done')).toBeVisible();
  }
  await page.goto('/wise-trace-test/#/prepare?section=materials');
  await page.getByLabel('What is the material called?').fill('Kraft pouches');
  await page.getByLabel('Quantity', { exact: true }).fill('100');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Saved', exact: true })).toBeVisible();
  await page.goto('/wise-trace-test/#/task/pack/' + batch);
  for (let i = 0; i < 8; i++) {
    if (await page.locator('.s-done').count()) break;
    if ((await page.locator('#s-step-title').innerText()) === 'How many pouches?')
      await page.locator('.s-step input[inputmode="decimal"]').fill('10');
    await page.locator('.s-step-foot .s-primary').click();
    await page.waitForTimeout(150);
  }
  await expect(page.locator('.s-done')).toContainText('10 pouches filled');
  const pack = all().find((r) => r.value.envelope.action === 'packaging')!.id;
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
  // Pouches: 6 sold, 2 given as samples, 2 damaged. The batch closes when none are left.
  await page.goto('/wise-trace-test/#/review/' + pack);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const out = async (kind: RegExp, count: string, price?: string) => {
    await page.goto('/wise-trace-test/#/work/' + pack);
    await page.goto('/wise-trace-test/#/task/sell/' + pack);
    await expect(page.locator('#s-step-title')).toHaveText('What happened to the pouches?');
    for (let i = 0; i < 8; i++) {
      if (await page.locator('.s-done').count()) return;
      const title = await page.locator('#s-step-title').innerText();
      if (title === 'What happened to the pouches?') await page.getByRole('radio', { name: kind }).click();
      if (title === 'How many pouches?') await page.locator('.s-step input[inputmode="decimal"]').fill(count);
      if (title === 'Price per pouch' && price) await page.locator('.s-step input[inputmode="decimal"]').fill(price);
      await page.locator('.s-step-foot .s-primary').click();
      await page.waitForTimeout(150);
    }
  };
  await out(/Sold/, '6', '5');
  await expect(page.getByRole('heading', { name: 'Sale saved: 30 USD' })).toBeVisible();
  await out(/gift or sample/, '2');
  await expect(page.getByRole('heading', { name: '2 pouches recorded' })).toBeVisible();
  await out(/Lost or damaged/, '2');
  await page.goto('/wise-trace-test/#/work/' + pack);
  await expect(page.locator('.w-state')).toHaveText('None left');
  await page.goto('/wise-trace-test/#/work/' + batch);
  await expect(page.locator('.w-state')).toHaveText('Closed');
  expect(all().map((r) => r.value.envelope.action)).toEqual(
    expect.arrayContaining(['material_disposition', 'movement']),
  );
});

test('on a small phone the main button is always reachable, readings can be marked not measured, and the review lists every answer', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const backend = service();
  await backend.connect(context);
  await signIn(page, 'alice');
  await addSupplier(page);
  await page.goto('/wise-trace-test/#/task/receive/');
  // A single supplier can still be changed: the button leads to adding another one.
  await expect(page.getByRole('button', { name: 'Different supplier' })).toBeVisible();
  const box = page.locator('.s-step input[inputmode="decimal"]');
  await box.fill('80');
  const next = page.locator('.s-step-foot .s-primary');
  // The main button sits above the menu bar, inside the screen.
  const inView = async () =>
    next.evaluate((b) => {
      const nav = document.querySelector('.w-nav')!.getBoundingClientRect();
      const r = b.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= nav.top + 1;
    });
  expect(await inView()).toBe(true);
  for (let i = 0; i < 10; i++) {
    const title = await page.locator('#s-step-title').innerText();
    if (title === 'Check before saving') break;
    if (title === 'When was the whey made?') await page.getByRole('radio', { name: /Last night/ }).click();
    if (title === 'Pasteurized milk?') await page.getByRole('radio', { name: 'Yes', exact: true }).click();
    if (title === 'Milk from') await page.getByRole('radio', { name: 'Cow', exact: true }).click();
    if (title === 'How it came') await page.getByRole('radio', { name: 'Supplier vehicle', exact: true }).click();
    if (title === 'Container') await page.getByRole('radio', { name: 'Food-grade drum', exact: true }).click();
    if (title === "Today's readings") {
      // No pH meter today: say so instead of inventing a number.
      await page.getByRole('button', { name: 'No meter today: not measured' }).first().click();
      await page.locator('.s-step input[inputmode="decimal"]').fill('6');
    }
    expect(await inView()).toBe(true);
    await next.click();
  }
  // The review shows every answer, including the age and the missing reading.
  const review = page.locator('.s-step');
  await expect(review).toContainText('Last night (12 to 24 hours ago)');
  await expect(review).toContainText('Pasteurized milk?');
  await expect(review).toContainText('Not measured');
  await next.click();
  await page.getByRole('button', { name: 'Decide now', exact: true }).click();
  await expect(page.locator('.s-banner')).toContainText('pH was not measured');
  expect(await inView()).toBe(true);
});
