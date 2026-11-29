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
6. **Backwards step and distance records** (`scripts/health/aggregate.ts`, `HealthAggregator.add`). Keep counting them, wholly in their start hour, like zero-length records. No code change; tests pin the behavior and the comments say why. *(Owner's decision after the final review, 2026-11-29; see "Changed after review" below.)*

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

## Changed after review

The owner first picked A. The final review found that the import drops each time's offset and keeps only the wall clock, so a real record that spans the fall-back hour (or a westward time-zone change) looks backwards: 01:59:30 to 01:00:10 for 40 real seconds. HealthKit never writes a truly backwards record, so in a real export the skip would only drop real steps, against the anti-goal above. The owner chose to undo the skip *(owner, 2026-11-29)*. These records count wholly in their start hour, as they did before this work, and they still mark the Watch as worn and feed workout step estimates.

## Left to the builder

- The exact wording of the new comments in item 3.
- Whether the item 1 test change belongs in `e2e/activity.e2e.ts` (it already checks `aria-label` against `/starts Jun 2025/`; tighten that to the new wording).
