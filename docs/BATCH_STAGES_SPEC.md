# Kishk worker app: stage pages

What the worker application has to be, after the December 2026 review with the project lead.
It replaces "one question per screen" with **one page per stage** and a **process sidebar**.
Status: Phase 1 in build. Recipe values and stage durations are still samples (see Open items).

## 1. Purpose

Cooperatives record what really happens, from whey arriving to labelled jars in stock, so that:

1. every jar can be traced back to the whey it was made from,
2. problems are seen and fixed by the people doing the work,
3. WISE can report true figures: whey received, whey used, kishk produced.

This only works if workers actually use the app. Ease of entry is part of keeping things in check, not its opposite.

## 2. Decisions (project lead, 14 Dec 2026)

| # | Decision | Rule in the app |
|---|---|---|
| D1 | No batch without a recorded whey delivery | Starting a batch needs at least one accepted delivery. If there is none, the page offers "Record a delivery" and returns to the batch. |
| D2 | Whey is accepted automatically when every receiving limit is met | No Accept/Reject step for good whey. Whey outside the limits asks one question: use it (with a reason, flagged) or don't use it. |
| D3 | A failed **critical** check stops the next stage; minor issues do not | "Finish stage" is blocked only by an open critical problem. Other missing or failed checks are shown as warnings and stay visible on the batch. |
| D4 | Workers handle problems themselves | A problem closes with: what was done (corrective action), then the check repeated and passing. No supervisor sign-off. |
| D5 | Production + inventory now; sales and distribution later | Selling with prices and customers is removed from the worker app. Stock goes down with "Jars out" (how many, why). |
| D6 | Four stages: Mix → Ferment → Dry → Pack | The sidebar and the pages. Receiving whey is its own page before them. |
| D7 | Recipe | Pending from the lead. Sample ratios are used until then. |

## 3. Kinds of rules

Every field and check carries exactly one of these:

- **Refuse:** physically impossible values (pH 14, negative kg, whey made in the future). The person corrects it before saving.
- **Flag:** missing or outside the limits. Work continues; the batch shows ⚠ until it is fixed.
- **Stop:** only for D1 (no batch without whey) and D3 (open critical problem stops the next stage).

## 4. Pages

### 4.1 Receive whey (one page)

| Field | Input | Rule |
|---|---|---|
| Supplier | chips; "+ Add supplier" | required |
| Amount | number, kg | required, > 0 (refuse) |
| When was the whey made | chips (within 6 h, this morning, last night…) | required; too old for the limit → cannot be used |
| pH, reception temperature | numbers, or "not measured" | limits from the procedure → flag; implausible → refuse |
| Container clean, looks, smells | one-tap normal / not normal, preset normal | not normal → flag |
| Pasteurized, milk from, transport, container type, supplier lot | prefilled from the supplier's last delivery, shown as one "Same as last time" row with Change | optional |

Saving shows the outcome right on the page: **Ready to use** (automatic, D2) or **Outside the limits**: *Use it anyway* (reason, flagged) / *Don't use it* (reason).

### 4.2 Batch page layout

- **Sidebar** (tablet and desktop) or a **4-step bar** under the title (phone): Mix · Ferment · Dry · Pack.
  Each step shows ✓ done, ● current (with "day 3 of ~7" for long stages), ○ later, ⚠ open problem.
  Tapping a step opens it. Earlier steps show what was recorded; later steps show what will be asked.
- Under the steps: the batch's running numbers: **whey in (kg) · ingredients · jars packed**.
- The page body is a short stack of cards. Each card is one check or one input group.
- One main button at the bottom: **Start batch**, **Finish mixing**, **Finish fermenting**, **Finish drying**, **Pack**.

### 4.3 Mix (procedure stages: preparation + mixing)

| Card | Content | Rule |
|---|---|---|
| Hygiene | checklist (equipment, area, personal hygiene, ingredients, containers, protection); "All OK" one tap | critical: a failed item stops "Finish mixing" until corrected and rechecked |
| Whey | accepted deliveries with kg left; kg used ("Use all") | D1: at least one, ≤ available (refuse over) |
| Ingredients | bulgur, salt… with suggested kg from the recipe × whey kg | optional; none recorded → flag "no bulgur recorded" |

For a new batch the hygiene check, whey and ingredients are saved together with **Start batch**.

### 4.4 Ferment (procedure stage: fermentation)

Day counter ("day 3 of about 7"), daily kneading as a row of day dots with "Kneaded today", "Add whey or ingredients",
**Finish fermenting**. Finishing early (< 75 % of the usual time) asks for confirmation; it never blocks.

### 4.5 Dry (procedure stage: drying)

Day counter, drying checks (temperature, every 12 h) as a log with "Record a check", **Finish drying**.
A reading outside the limits opens a problem (major: flagged, does not stop).

### 4.6 Pack (procedure stages: grinding & sieving + ready to pack)

"Ground and sieved" (one tap), then the packing card: jar/pouch type, size, count; best-before and label are computed.
Yield (kg packed ÷ kg in) outside the expected range asks for a reason. A batch can be packed in several sessions.

### 4.7 Problems and corrective action (D4)

A failed check turns its card red: **What did you do?** (quick choices + optional words), then **Check again**.
A passing recheck closes the problem. A failing recheck keeps it open. The history keeps the failure, the action and the recheck.

### 4.8 Today

- Two big actions: **Receive whey**, **Start a batch**.
- **Batches under way**: each row shows the 4-step bar and the current day; tapping opens the batch on its current stage.
- **Needs attention**: open problems and whey outside the limits.

### 4.9 Stock (Phase 2)

Jars per batch with best-before, "Jars out" (count + reason: sold, given, used, damaged). No prices, no customers.
Jars still waiting for review, or past their best-before, can only be written off as damaged or lost.
Packing can take several sessions; the oldest jars are listed first.

## 5. How it is stored

No new record types. The pages write the existing actions (`receipt`, `testing_review`, `batch` with `allocations`,
`checkpoint`, `stage`, `packaging`, `movement`, `testing_resolve`), so earlier shared records still read correctly.

- Stage pages group procedure stages with an optional `phase` key on each stage (sample: preparation and mixing → `mix`,
  grinding and packing → `pack`). A procedure without phases shows one page per stage.
- Automatic acceptance (D2) writes a `testing_review` with `automatic: true` right after the receipt.
- Corrective action (D4) writes the recheck `checkpoint`, then `testing_resolve` with `definition_key` and
  `corrective_action`. A resolve for a check is refused unless that check's latest record passed.
- Finishing a stage (D3) is refused only when a critical check of that stage failed and was not resolved, or was never recorded.
- The recipe is an optional `recipe` block in the procedure: kg of each ingredient per kg of whey.

### 5.1 Server build (Phase 3)

The self-hosted server applies the same rules when the approved procedure turns them on
(migration `202612150095_lead_rules.sql`). A procedure without these switches keeps the PRD rules. The sample
procedure turns them all on.

| Switch | Rule |
|---|---|
| `blocking_checks: 'critical'` | D3: a stage is refused only when a critical check of that stage was never recorded or has an open problem. Release, photo and interval gates count only critical required checks. |
| `require_whey: true` | D1: a batch cannot leave its first stage without whey added to it. |
| `auto_accept_whey: true` | D2: a whey receipt within every reception spec, within its maximum age, with normal appearance, odour and container, is accepted at once. Any other receipt stays `received` for a person. |
| `worker_problem_fix: true` | D4: the new `problem_fix` action (`lot_id`, `definition_key`, `corrective_action`) closes a check's open problems once its latest record passed. A held batch, and its held jars, go back to their earlier state when no critical problem is left. An earlier stage's check can be recorded again while it has an open problem. |
| `auto_release: true` | Jars are released when packed if the batch has no open problem (a yield outside the range opens one), its blocking checks are on record and the lab rule is met. Otherwise they wait, and enter stock when the worker closes the last problem. More jars can be packed from a released batch. |
| `jars_out: true` | `movement` accepts `sold`, `given`, `used` and `damaged` for jars. The first three need released, in-date jars without a critical problem. They are kept as `sold`, `distributed`, `distributed` and `disposed`, with the worker's reason. |

Automatic acceptance and release write a `decision` with `automatic = true` and no PIN sign-off. A person's
decision still needs one. Automatically released batches carry `wise_review` so a supervisor can look at them later.

## 6. Delivery

| Phase | Content |
|---|---|
| 1 | Batch page with sidebar; Mix, Ferment, Dry, Pack pages; corrective-action loop; D2 automatic acceptance; D3 rule; Today points to batch pages; one-page receiving |
| 2 | Stock page with "Jars out"; remove sales from the worker app; packed jars enter stock without a separate review when the batch has no open problems (also needs a normal yield; otherwise the jars wait for review) |
| 3 | Same rules in the self-hosted server build (SQL stage rule, automatic acceptance, worker-closed problems), recipe from the lead, usability test with producers |

## 7. Open items

- Recipe ratios, fermentation and drying durations (D7): the lead will send them.
- Which checks are critical is set per check in the procedure; the sample marks hygiene as critical.
- The server build applies these rules only through the procedure switches (section 5.1). Its producer screens still use the
  earlier workspace; moving them to this worker app is still to be decided.
