# Activity tab review leftovers: design

**Status:** proposed 2026-11-29. Approved 2026-11-29.
**Scope:** one short PR. Closes issue #22 ("Tidy six small leftovers from the Activity tab review").
Choices are the author's unless marked as the owner's.

## Why

These six items were parked during the PR #20 review. Each one is small, but each makes the app a little less accurate: a screen reader says the wrong thing, a comment calls Health data "synced", a bad setting gives an unclear error, or a test skips the shared helper.

## Goals

1. **Screen-reader label** (`src/components/ActivityRow.tsx`, the `label` array). The row's `aria-label` says "range starts before your Watch" or "range starts Jun 2025". It describes the data, not the range, so it becomes "no data before your Watch" (or "…before your first workout") and "data starts Jun 2025". The visible text under the row's name stays the same.
2. **Days vs. months.** Already fixed: `startsAfter` compares months (`ActivityRow.tsx:63`). Nothing to do; the PR description says so.
3. **"Synced" Health data.** Hevy data is synced and Health data is imported. Fix the wording in `plugins/personal-data.ts` (the comments at lines 1 and 41) and `e2e/fixtures.ts:2`. Only comments change.
4. **Empty `HEALTH_OUT`** (`scripts/import-health.ts:13`). With `??`, an empty value is used as the output path and the import fails with a raw ENOENT error. Use `||` so an empty value means "not set" and the default file is used. Add a case to `scripts/import-health.test.ts`.
5. **Inline route** (`e2e/activity.e2e.ts`, the test "keeps a real export's last days beside the Hevy sample"). Replace the inline `page.route` with `serveHealth(page, health)`, like every other test in the file.
6. **Backwards step and distance records** (`scripts/health/aggregate.ts`, `HealthAggregator.add`). Skip a quantity record whose end is before its start, as sleep already does. Keep zero-length records: they go wholly to their start hour, as `splitByHour` documents. *(Owner's decision, approach A below.)* Add a test for each case to `scripts/health/aggregate.test.ts`.

## Non-goals

- Changing what any row, chart or detail page shows.
- Renaming "synced" anywhere it correctly refers to Hevy (for example, `syncedEndingDaysAgo` and `serveSynced`).
- The nine items in `docs/review-minors-issue.md`, which belong to a different issue.

## Anti-goals

- A step or distance total that disagrees with the Health app. That's why zero-length records stay.

## Approaches for item 6 (owner picked A)

- **A. Skip only backwards records (chosen).** HealthKit counts zero-length samples in its totals, so keeping them keeps our numbers matching the Health app. HealthKit doesn't allow backwards samples, so skipping them is only a guard against a broken export.
- **B. Skip end ≤ start, as the issue says.** This matches the sleep rule, but it could drop real steps and make totals lower than the Health app's.

The rest of the issue has one sensible fix per item.

## Left to the builder

- The exact wording of the new comments in item 3.
- Whether a backwards record should also be left out of the workout step estimates (`StepRecords`). It should, so all step figures follow the same rule: skip it before any of the quantity code runs.
- Whether the item 1 test change belongs in `e2e/activity.e2e.ts` (it already checks `aria-label` against `/starts Jun 2025/`; tighten that to the new wording).
