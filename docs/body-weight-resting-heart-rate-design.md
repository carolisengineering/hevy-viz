# Body weight, resting heart rate and training days on the Activity tab: design

**Status:** implemented in PR #26, merged 2026-11-29. Proposed and approved 2026-11-27.
**Scope:** one PR. Follows the four Apple Health projects; picks up "Body weight and resting heart rate are in the export too and can join a later project" from `docs/activity-history-design.md`.
Choices are the author's unless marked as the owner's.

## Why

The owner wants to see long-term trends over time across all their health metrics, and to see them next to their lifting *(owner, 2026-11-27)*. The Activity tab already puts five Health measures on one month-by-month timeline. This adds body weight and resting heart rate to it, and a row of training days from Hevy, so one screen shows how everything has moved over the years.

## Goals

- `npm run health` also reads body weight and resting heart rate, and writes them to `data/health.json`.
- The Activity tab gets three new rows on its shared timeline: **Training days per week** (from Hevy) first, then the five existing rows, then **Body weight** and **Resting heart rate** *(owner: option 2, 2026-11-27)*.
- Each new row opens a detail page like the existing five: a monthly chart with yearly marks, and a table of years.
- Body weight follows the header's lb/kg switch.

## Non-goals

- Body fat, lean mass, BMI, VO2 max and heart rate variability. The export has them; they can join later the same way.
- Conclusions: no correlations, no "your resting heart rate drops when you train more". Rows side by side, nothing more. (Project 4, "Sleep and activity against lifting", stays where it is.)
- Strength (main lifts) on the Activity tab. It's one line per lift and doesn't fit one row. It may become a later row.
- The Last 4 weeks card and the calendar's day panel. Neither changes in this PR.
- MCP tools for health data.

## Anti-goals

- **Double counting weight.** Several apps write weight to Health, and some copy each other. A day has one weight, never an average of copies or a sum.
- **Zeros where nothing was recorded.** A month with no weigh-ins is a gap. Resting heart rate before the Watch is missing, not low. Training days before the first Hevy workout are missing, not "0 a week".
- **A partial month that reads as a slump.** Training days are counted per week of the days the month actually covers, so the current month, or the month the window starts in, isn't drawn as a drop.
- **Values in the repo.** The repo is public. This document, tests and fixtures keep to formats and invented values, as before.

## What the owner's export holds

From a structural look on 2026-11-27 (record types, sources, units and years only; no values):

- **Body weight** (`HKQuantityTypeIdentifierBodyMass`), all in `lb`, from four sources: the VeSync scale app (2023 to now, the most readings), Lose It! (2022 to now, mostly 2022–2023, the oldest), MacroFactor (2025 to now) and Hevy (a few in 2023–2024). No `device` attribute. MacroFactor and Hevy likely copy some scale readings; Lose It! readings may be typed in.
- **Resting heart rate** (`HKQuantityTypeIdentifierRestingHeartRate`), `count/min`, from the Watch only, about one a day from late 2023. Its records carry no `device` attribute.

## Approaches

The owner picked approach 2 *(owner, 2026-11-27)*.

1. **Two new rows only.** Weight and resting heart rate join the Activity tab; lifting stays on its own tabs. Smallest, but comparing lifting with health means switching tabs, and their ranges don't line up by eye.
2. **Two new rows plus a training-days row (chosen).** One screen, one timeline, everything. Training days are already counted for the Overview and the Last 4 weeks card, so the new code is small.
3. **A new Trends tab** stacking every health and lifting measure. Most flexible, but mostly repeats the Activity tab and leaves two places to look.

## The import

### Records read

Two more `Record` types join the four already read; nothing else about the read changes (streaming, only wanted lines, no values printed):

- `HKQuantityTypeIdentifierBodyMass`. Accept unit `lb` or `kg`; any other unit is an unreadable record, as for distance. Stored in kilograms.
- `HKQuantityTypeIdentifierRestingHeartRate`. Accept unit `count/min` only.

A reading's day is the local wall-time day of its `startDate`, as for every other record.

### One weight per day

- When a day has readings from more than one source, take the source highest in this order: **VeSync, then MacroFactor, then Lose It!, then Hevy, then any other source**. The scale measures; the others may copy it or be typed in. Sources are matched by `sourceName`, exactly. The four names above are the exact `sourceName` values in the owner's export (read from the attribute on 2026-11-27; none contains an XML entity).
- When the chosen source has more than one reading that day, take its **first** (earliest `startDate`). A morning weigh-in is the usual one. *(Author's call.)*
- Keep the rule in one small pure function, like the step rules, so the order is easy to change.

### Resting heart rate

- The Watch writes about one a day. If a day has more than one reading, take their average. *(Author's call: there is only one source, so nothing is a copy.)*

### File shape

Two optional fields on each day, following the existing rules (a missing measure is left out, never `null` or `0`; a day with no measures is left out):

```json
{ "date": "2026-11-24", "steps": 8412, "weight_kg": 68.95, "resting_hr": 58 }
```

- `weight_kg` to two decimals; `resting_hr` a whole number.
- The summary at the end of `npm run health` prints each new measure's date range, as for the others. Never values or source names.
- An older `data/health.json` without these fields still loads; the new rows simply say there is no data until the owner re-imports.

## The Activity tab

### Rows

Eight rows, in this order, all on the existing shared timeline (monthly, over the header's range):

1. **Training days per week** (Hevy)
2. Steps per day
3. Distance per day
4. Exercise per day
5. Active calories per day
6. Sleep per night
7. **Body weight**
8. **Resting heart rate**

Each row keeps the current row's parts: the line of monthly values, the dashed average over the range, and the latest complete month's value on the right. The row is a link to its detail page.

### Training days per week

- A month's value is the training days in it divided by the weeks it covers: `days trained ÷ (days covered ÷ 7)`. "Days covered" counts only the days of the month that are inside the window, on or after the first Hevy workout and on or before the training data's last day (below). This is the same "days a week" the Last 4 weeks card shows.
- A training day is a day with at least one Hevy workout, from the existing `Training.days` (local days, the app's time zone).
- Months before the first Hevy workout have no value, and the row says "before your first workout" where the line starts, in the same way exercise says "before your Watch".
- **Where the training data ends.** With real Hevy data, the row stops at the last synced day (from `synced_at`), so a stale sync doesn't draw recent weeks as empty. With the Hevy sample beside the health sample (the demo), it follows the sample's dates. With the Hevy sample beside a real export, the row is left out, as the Last 4 weeks card already does: invented workouts never sit beside real health data.
- The row's window is the tab's window; All time still starts at the first Health day. Workouts before that day aren't shown on this tab; the Hevy tabs have them.
- Formatted with one decimal: "2.5 a week" on the right and in tables, "2.5" in chart tooltips. *(Author's call.)*

### Body weight

- A month's value is the average of its days with a weight, like the existing measures.
- Shown in lb or kg by the header's switch, one decimal ("152.4 lb", "69.1 kg").
- **The detail page's table of years gets a "Change" column:** the year's last month with data minus its first month with data, signed ("−3.2 lb"). A year with only one month of data shows "—". This is the question people most often ask of weight over years. *(Author's proposal, 2026-11-27; the owner didn't object.)* The other measures' tables don't get the column.

### Resting heart rate

- A month's value is the average of its days with a reading. Whole beats per minute ("58 bpm").
- Before the first reading, the row and its detail page say "before your Watch", the same way exercise minutes do now.

### Detail pages

`#/activity/training`, `#/activity/weight` and `#/activity/heart-rate`, using the existing detail page as is: one large chart with yearly marks, a table of years (with the Change column for weight only), keyboard crosshair, and the table view. For training days, the "days with data" column in the table of years reads as weeks covered or is left out; the builder picks whichever stays honest for a count-based measure.

### Sample data

`npm run sample` adds plausible weight and resting heart rate to `public/data/sample-health.json`: weight on most days but not all (a few gaps of a week or more, so gaps show), slowly drifting over the two years; resting heart rate starting on the sample's Watch start day. The training row in the demo uses the existing Hevy sample.

## Code layout

- `scripts/health/read-export.ts`: two more prefixes and parse branches. `scripts/health/aggregate.ts`: two new record kinds and the one-weight-per-day rule as a pure function.
- `src/core/types.ts`: `weight_kg?` and `resting_hr?` on `HealthDay`.
- `src/core/health.ts`: the two health measures join the list the Activity tab shows, without joining the Last 4 weeks card (which keeps its current five rows and labels). A pure function for training days per week by month, built on `Training`, so a later MCP tool can use it.
- `src/format.ts`: formats for the three new measures, weight following the unit switch.
- `src/views/Activity.tsx`, `ActivityDetail.tsx`, `ActivityRow.tsx` and the route list: the three rows and pages.

## Acceptance

- Unit tests: a day with weight from the scale and MacroFactor (the scale wins); a day with only Lose It! and Hevy (Lose It! wins); two scale readings in a day (the first wins); a weight in `kg` and one in `lb`; an unknown weight unit fails as an unreadable record; two resting heart rate readings in a day (averaged); a day with only a weight is still written; an old `health.json` without the new fields loads; training days per week over a partial first month, a partial current month, and a stale sync; the training row left out for the Hevy sample beside a real export; the weight Change column for a year with one month of data.
- The end-to-end test on the sample reaches the three new detail pages.
- **Checkpoint with the owner, after the importer and before the tab.** The owner runs `npm run health` on the real export. Claude, locally and without committing anything, prints the weight and resting heart rate for five days spread over the years, including one day with readings from two apps whose values differ, and says locally which app won that day. The owner compares them with the Health app: weight within 0.1 lb of the scale's reading, resting heart rate exact. The PR records only whether each check passed.
- `npm run health` stays under two minutes on the owner's laptop.

## Left to the builder

- How the training row shares code with `ActivityRow`, which today takes `HealthDay` measures.
- The y-axis padding for weight and heart rate, whose month-to-month changes are small next to their size.
- The exact wording and placement of the "before your first workout" note.
- Sample data shapes, within the rules above.
