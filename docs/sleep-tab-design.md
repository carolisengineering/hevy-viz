# Sleep tab, part 1: sleep measures over the years: design

**Status:** implemented in PR #28, merged 2026-11-30. Proposed and approved 2026-11-28.
**Scope:** one PR, the first of two. This is project 4 of the Apple Health projects, "Sleep and activity against lifting" (`docs/activity-history-design.md`), as reshaped by the owner on 2026-11-28. Part 2 (below) gets its own design after this part's checkpoint.
Choices are the author's unless marked as the owner's.

## Why

The owner wants to know how their exercise habits affect how well they sleep *(owner, 2026-11-28)*. That reverses the project's working title: exercise is the cause being looked at, and sleep is the outcome. They want something to come back to, not a one-time answer *(owner)*.

"How well" is more than how long. The app keeps only time asleep today. The owner wants all the sleep measures: stages, resting heart rate, respiratory rate and temperature *(owner)*.

The project's standing condition still holds: build it "only if the data can support honest conclusions" *(owner, 2026-11-25)*. That is why it comes in two parts *(owner: approach A in two parts, 2026-11-28)*. Part 1 imports the measures and shows them over the years, which is worth having whatever the data turns out to be. Part 2, the comparisons against exercise, is designed after a checkpoint shows how many nights have each measure.

## Goals (part 1)

- `npm run health` also reads sleep stages, time awake, respiratory rate and wrist temperature, and writes them per night to `data/health.json`.
- A new **Sleep** tab, after Activity, shows each sleep measure as a row on a shared monthly timeline over the header's range, like the Activity tab.
- Each row opens a detail page like the Activity tab's: a monthly chart with yearly marks, and a table of years.
- A checkpoint on the real export confirms the figures and counts the nights with each measure, as input to part 2's design.

## Non-goals (part 1)

- Any comparison with exercise. That is part 2.
- Bedtime, wake time and their regularity. The export can give them; they can join later as rows, or as part 2 factors.
- Heart rate variability, blood oxygen and the Watch's sleep score. The owner didn't ask for them.
- Changes to the Activity tab (its "Sleep per night" row stays), the Last 4 weeks card, or the calendar's day panel.
- MCP tools for sleep data.

## Anti-goals

- **Zeros where nothing was recorded.** Stages before the Watch recorded them are missing, not "0 min deep". Wrist temperature from a Watch that can't measure it is missing. Each row says why its line starts where it does.
- **Double counting.** The phone and the Watch both write sleep. Time asleep keeps its existing union rule. Stages are never added up across sources (below).
- **A number that disagrees with the Health app.** As before, that's a failure even if the chart looks fine.
- **Values in the repo.** The repo is public. This document, tests and fixtures keep to formats and invented values.

## Approaches

The owner picked A, in two parts *(owner, 2026-11-28)*.

- **A. A new Sleep tab (chosen).** Sleep gets its own place to grow, with the measures over the years on top and, in part 2, the comparisons below. The Activity tab isn't crowded further (it reaches eight rows with the weight and heart rate project). It is the most new screen.
- **B. Grow the existing Sleep detail page** (`#/activity/sleep`). Least new navigation, but a one-chart page would hold eight measures and a comparison section, two clicks deep. A poor fit for something the owner comes back to.
- **Dropped: MCP tools only.** Nothing to look at on return. Could be added later.

## What Apple records

From general knowledge of the export format. The checkpoint confirms each against the owner's export; the builder adjusts names and units to what the export actually holds.

- **Sleep stages** (`HKCategoryTypeIdentifierSleepAnalysis`, already read): `AsleepCore`, `AsleepDeep`, `AsleepREM`, `Awake` from the Watch since watchOS 9 (fall 2022). Before that, and from the phone, only `AsleepUnspecified` and `InBed`.
- **Respiratory rate** (`HKQuantityTypeIdentifierRespiratoryRate`), `count/min`, many readings a night, from the Watch during sleep.
- **Wrist temperature** (`HKQuantityTypeIdentifierAppleSleepingWristTemperature`), `degC`, about one a night, Series 8, Ultra and later Watches only. The Health app shows it as a change from the owner's baseline.
- **Resting heart rate** (`HKQuantityTypeIdentifierRestingHeartRate`), one a day. Imported by the weight and heart rate project as `resting_hr`.

## Order

This part builds after the weight and heart rate project, and reuses its `resting_hr` field and import as they are. Both projects change the same files (the importer, `HealthDay`, `health.ts`, `format.ts`, `ActivityRow`), so **this part's plan is written after the weight project merges**, against the code as it is then. *(Author's call, from the builder check.)* If the order changes, this part imports resting heart rate itself, by that project's rules, and the weight project's plan drops that work.

## The import

### Which night

Every new measure files under the night's day by the existing rule (`nightDay`): an interval belongs to day D when it ends in (D−1 18:00, D 18:00]. A night files under the morning it ends. A nap files under its own day, as it does for time asleep.

### Stages

- For each night, stage minutes come from **one source**: the source with the most staged time that night (core + deep + REM + awake). Stages from different sources are never merged or added. *(Author's call: two sources' stages can't be merged into one honest split, and in practice only the Watch writes stages.)*
- Within that source, overlapping intervals of the same stage are merged before counting, as time asleep does.
- Written per night: `deep_min`, `rem_min`, `core_min`, `awake_min`, whole minutes. A night with no staged records has none of the four.
- `awake_min` counts only `Awake` records from the chosen source. `InBed` is still ignored.
- The stages don't have to add up to `sleep_min`. Time asleep keeps its own rule (the union of every source's asleep time) so the existing row doesn't change. The detail page notes the difference in one line if the checkpoint shows it's large.

### Respiratory rate

- A night's value is the average of the readings whose time falls inside that night's asleep intervals (any source's, as for time asleep). *(Author's call: daytime readings, from workouts for example, aren't sleep.)*
- Written as `resp_rate`, breaths per minute, one decimal.

### Wrist temperature

- One reading a night; if there are more, their average.
- Written as `wrist_temp_c`, in °C, two decimals, as the export holds it. The export most likely holds absolute temperatures, and Apple doesn't export the baseline it measures changes from. The import stores what the export holds; the display (below) handles the baseline.

### File shape

Optional fields on each day, following the existing rules (a missing measure is left out, never `null` or `0`; a day with no measures is left out):

```json
{ "date": "2026-11-24", "sleep_min": 418, "deep_min": 52, "rem_min": 95, "core_min": 271, "awake_min": 18, "resp_rate": 14.6, "wrist_temp_c": 0.21, "resting_hr": 58 }
```

- The summary at the end of `npm run health` prints each new measure's date range, and the number of nights with it, never values.
- An older `data/health.json` without these fields still loads; the new rows say there is no data until the owner re-imports.

## The Sleep tab

### Rows

On a shared monthly timeline over the header's range, ending on the export date, like the Activity tab:

1. Time asleep (the existing `sleep_min`)
2. Deep sleep
3. REM sleep
4. Core sleep
5. Awake
6. Resting heart rate
7. Respiratory rate
8. Wrist temperature

Each row has the Activity row's parts: the line of monthly averages, the dashed average over the range, and the latest complete month on the right. A month's value is the average of its nights with a value. The row is a link to its detail page.

### Missing data

- Before a measure's first night, the row says why, where its line starts: "before sleep stages" for the four stage rows, "before your Watch" for resting heart rate and respiratory rate, "before your Watch measured it" for temperature.
- A measure with no nights at all (no temperature from this Watch, say) shows its row with a plain note and no line, rather than vanishing, so the owner can see it was looked for.

### Formats

- Minutes as on the Activity tab: "7h05" for time asleep, "52 min" for the stages and awake.
- Resting heart rate "58 bpm"; respiratory rate "14.6 breaths/min".
- Wrist temperature as a signed change from the owner's usual ("+0.4 °F"), as the Health app presents it. It follows the header's unit switch, °F with lb and °C with kg, as distance follows it with mi and km.
- **The baseline** is the median of all nights in the file, fixed: it doesn't move with the header's range. Apple's own baseline isn't exported and moves over time, so a night's figure won't match the app's exactly; the row and detail page say "compared with your usual over all nights, not Apple's baseline". *(Author's call, from the builder check: a fixed baseline keeps changes over the years visible, which a rolling one would flatten, and part 2 compares nights with each other, where the baseline cancels out.)* If the export turns out to hold changes from baseline, show them as they are and drop this rule.

### Detail pages

`#/sleep/<measure>` for each row, reusing the Activity detail page as it is: one large chart with yearly marks, a table of years, keyboard crosshair and the table view. Back link to the Sleep tab.

### Sample data

`npm run sample` adds plausible stages, awake time, respiratory rate and wrist temperature to `public/data/sample-health.json`, with stages starting partway through the sample (so "before sleep stages" shows) and some nights missing.

## Code layout

- `scripts/health/read-export.ts`: sleep records keep their stage value instead of only `asleep`; two new quantity prefixes.
- `scripts/health/aggregate.ts`: the one-source-per-night stage rule and the in-sleep respiratory rule as small pure functions.
- `src/core/types.ts`: the new optional fields on `HealthDay`.
- `src/core/health.ts`: a sleep measure list beside `MEASURES`, so the existing monthly, yearly and window averages work on the new fields. `MEASURES` itself (the Activity tab, the Last 4 weeks card, the day panel) doesn't change.
- `src/format.ts`: formats for the new measures, temperature following the unit switch.
- `src/views/Sleep.tsx`, the header's tab list and the route list: the tab and its pages, reusing `ActivityRow` and `ActivityDetail`.

## Acceptance

- Unit tests: a night with Watch stages and phone `AsleepUnspecified` (stages from the Watch, time asleep unchanged); two sources with stages on one night (one source wins, nothing added); a night without stages; respiratory readings inside and outside the asleep intervals; a nap's respiratory reading; two temperature readings in a night; an old `health.json` loads; the temperature format in °F and °C.
- The end-to-end test on the sample reaches the Sleep tab and one detail page per kind of measure.
- **Checkpoint with the owner, after the importer and before the tab.** The owner runs `npm run health` on the real export. Claude, locally and without committing anything:
  - prints five nights spread over the years, and the owner compares them with the Health app's sleep view for that morning: each stage within 5 minutes; respiratory rate inside the range the app shows for that day; wrist temperature by the **difference between two nights in a row**, within 0.1 °F of the same difference in the app (the baselines cancel out);
  - says whether the export holds absolute temperatures or changes from baseline;
  - reports how many nights have each measure, per year, and how many of those follow a Hevy training day. These counts are the main input to part 2.
  The PR records only whether each check passed and the counts per year.
- `npm run health` stays under two minutes on the owner's laptop.

## Part 2: the comparisons (designed later)

What the owner has said so far, for part 2's design to start from:

- **Question:** how exercise habits affect how well the owner sleeps *(owner)*.
- **Exercise factors, "all of the above"** *(owner)*: lifting or rest day; how hard (volume, sets or length, from Hevy); how late (the workout's start time); overall activity (steps, exercise minutes, active calories).
- **Sleep measures:** everything part 1 imports.
- **The night after** a day is the night filed under the next morning. *(Author's proposal; the owner didn't object.)*
- **Honesty** *(owner's condition)*: every comparison shows how many nights are behind it. A difference too small to tell from normal night-to-night variation reads "no clear difference" rather than a number. No finding appears unless the data shows it.
- **Place:** below the rows on the Sleep tab *(owner: approach A)*.

Open for part 2's design: how "too small to tell" is decided, how to keep things like weekends and seasons from posing as effects of exercise, and how continuous factors (steps, start time) are split into groups.

## Left to the builder

- How `ActivityRow` and `ActivityDetail` are shared between the two tabs.
- The y-axis padding for measures whose month-to-month changes are small next to their size.
- Exact wording and placement of the "before …" notes.
- Sample data shapes, within the rules above.
