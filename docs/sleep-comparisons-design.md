# Sleep tab, part 2: how exercise lines up with sleep: design

**Status:** proposed and approved 2026-12-01.
**Scope:** one PR, the second of two. Part 1 is `docs/sleep-tab-design.md` (implemented in PR #28). This is project 4 of the Apple Health projects, as reshaped by the owner on 2026-11-28.
Choices are the author's unless marked as the owner's.

## Why

The owner wants to know how their exercise habits affect how well they sleep, and wants something to come back to, not a one-time answer *(owner, 2026-11-28)*. Part 1 put the sleep measures on the Sleep tab over the years. Part 2 sets them against exercise.

The project's standing condition: build it "only if the data can support honest conclusions" *(owner, 2026-11-25)*. Part 1's checkpoint found about three years of staged nights in the owner's export, roughly two-thirds of them after a lifting day, which is enough for the comparisons below.

## Goals

- A section below the eight rows on the Sleep tab that lists, for four exercise habits, the sleep measures that differ clearly on the night after, with the size of each difference and the number of nights behind it *(owner: the findings list, option A, 2026-12-01)*.
- Comparisons that don't mistake the day of the week or the time of year for an effect of exercise.
- A test for "clear" strict enough that, across every comparison on the page, a difference that is only chance rarely appears.

## Non-goals

- Detail pages or charts for a finding. A finding is a line of text. They can come later.
- Bedtime, wake time, heart rate variability, blood oxygen. Not imported.
- Habits beyond the four below (caffeine, alcohol, cardio from other apps). Apple Health workouts other than Hevy's don't count as lifting.
- MCP tools for the comparisons.
- Changes to part 1's rows, detail pages or import.

## Anti-goals

- **A finding the data doesn't support.** A difference that could be chance reads "no clear difference" *(owner's condition)*. Better to show nothing than a confident number that is noise.
- **Weekends or seasons posing as exercise.** In the owner's data, rest days are unevenly spread across the week. A naive "lifting vs. rest" average would partly measure "weekday vs. weekend".
- **Good-or-bad labels.** The page states the difference ("Deep sleep +9 min"), never "better" or "worse": for respiratory rate or wrist temperature there's no clear good direction, and the owner draws the conclusion. *(Author's call.)*
- **The owner's values in the repo.** The repo is public. This document, tests, fixtures and the PR description keep to rules and invented values. The checkpoint's results are shown to the owner locally only.
- **Invented workouts beside a real export.** As on the Activity tab (`trainingBesideHealth`), the Hevy sample never sits beside a real Health export.

## Approaches

The owner picked A *(owner, 2026-12-01)*.

- **A. Matched comparison with a shuffle test (chosen).** Group nights by weekday and three-month block; within each group compare the two kinds of night; average those gaps. To judge whether the gap is real, shuffle the habit labels within each group a few thousand times and see how often chance alone gives a gap as large. Easy to explain in one line on the page, and it assumes nothing about the shape of sleep data, which for stage minutes is often lopsided.
- **B. Regression on habit, weekday and month.** The textbook method, and it can separate habits that move together (a long day that is also a late day). Harder to explain on the page; assumes a straight-line effect with bell-curve noise; needs hand-written, tested math or a new library.
- **C. Plain averages with error bars, nothing matched.** Simplest, but the uneven week would leak straight into the lifting result. Dropped.

## The habits

Each habit is a property of an exercise day D. Its effect is read on **the night after D**: the Health day D+1, the night that ends on the morning after *(author's proposal from part 1; the owner didn't object)*. Lifting means a Hevy workout on D, by the existing `training.days` (local day of the workout's start).

| Habit | Group | Compared with | Among |
|---|---|---|---|
| **Lifting** | days with a Hevy workout | days without one | all days Hevy covers |
| **Late workouts** | latest workout start at 8 pm or later *(owner)* | latest start before 8 pm | lifting days |
| **Long workouts** | top third by time lifting *(owner: length, not working sets or volume)* | bottom third | lifting days |
| **Steps** | top third by steps | bottom third | all days, matched on lifting (below) |

- **Late:** on a day with more than one workout, the latest start counts, since it is closest to bed. *(Author's call.)* Start times are local, by the same time zone as `training.days`.
- **Long:** a day's time lifting is `DayLoad.minutes`, the union of its workouts' intervals. Days without a usable length (`minutes` is 0, because no workout had a usable `workoutMinutes`) are left out of this habit. The owner chose length over working sets because they don't spend much time chatting between sets *(owner, 2026-12-01)*.
- **Steps:** one measure stands in for overall activity. In the owner's data, steps, exercise minutes and active calories mostly agree, and the last two include lifting time, so they'd partly measure lifting again. *(Author's call; the owner's notes listed all three.)* Lifting is part of the matching for steps: a lifting day is only compared with lifting days, a rest day with rest days.
- **Thirds** are cut over the days in the comparison period (below), once, and don't move with the header's range. A day exactly on a cut goes to the middle third. The middle third is left out.

## The sleep measures

All eight of part 1's rows, with the same values: time asleep, deep, REM, core, awake, resting heart rate, respiratory rate, and wrist temperature as a change from the usual. That is 4 habits × 8 measures = 32 comparisons.

- Each comparison uses only nights that have that measure **and** at least 3 hours asleep, so every count really is nights, including for resting heart rate, which is recorded on days the Watch wasn't worn to bed. *(Author's call, from the builder check.)* Wrist temperature, which starts later, has fewer nights; its count says so.
- **Resting heart rate** is the Health app's figure for day D+1, which covers that whole day, not only the night. It stays, because the owner asked for all the measures; a one-line note under the section says so. *(Author's call.)*
- **Naps** are merged into their day's figures by part 1's import (`nightDay`), so a nap the day after can't be separated from the night without changing the import. Nap-only days (under 3 hours asleep in total) are left out of every comparison by the rule above; naps that share a day with a night stay in. In the owner's data nap-only days are rare. *(Author's call; changing the import is out of scope.)*
- **Zero stages:** part 1's rule stays (a staged night writes 0 for a stage its source never recorded). The owner's export has no staged nights with 0 deep sleep. *(Author's proposal, 2026-12-01; the owner didn't object.)*

## Which nights

- **The comparison period** runs from the first night with sleep stages to the last complete night: the night after day D counts when D is on or after Hevy's first workout day, D is on or before `trainingCoverEnd` (so days after a stale sync aren't counted as rest), and D+1 is before the export date (the night on the export date may be cut short).
- **It ignores the header's range.** A short range would almost always read "no clear difference", which is no use to come back to. The section's heading names the period ("all nights since Jan 2024"). *(Author's proposal; the owner didn't object.)*
- Before stages began, time asleep came from other sources (the phone), so the period starts with stages for every measure, to keep one era. *(Author's call.)*

## Is the difference clear?

### Matching

Every night is put in a **cell**: the weekday of D, crossed with the three-month block D falls in (Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec **of that year**). Matching on the block within its year keeps the time of year out, and also slow changes over the years: new Watch models, watchOS changes to how stages are scored, fitness. *(Author's call: the conversation said "weekday and season". Matching on the year too costs some nights in thin cells and closes a gap the owner would care about.)* For **steps**, the cell is also split by lifting or rest day.

Within a cell, the gap is the mean of one group's nights minus the mean of the other's. A cell with no nights in either group drops out. The overall difference is the weighted average of the cells' gaps, each weighted by n₁·n₂/(n₁+n₂), so a cell with 10 nights on each side counts more than one with 19 and 1.

The nights shown are the nights in cells that took part, in each group.

### The shuffle test

- Within each cell, shuffle which nights are in which group (keeping the group sizes), recompute the overall difference, and repeat **5,000** times. The p-value is the share of shuffles whose difference is at least as far from zero as the real one, either way, counting the real one: (k + 1) / (5,000 + 1).
- The random numbers come from a fixed seed, so the page shows the same result on every visit with the same data.
- **The bar for "clear"** is set across all 32 comparisons at once with the Holm method, at 5%: sort the p-values, and the i-th smallest must be under 0.05 / (32 − i + 1), stopping at the first that isn't. So a page of noise shows a finding less than one time in twenty. *(Author's call: the owner's condition is "no finding unless the data shows it", and this is the strict end.)*
- **Too few nights:** a comparison with fewer than 20 nights in either group isn't tested and isn't counted among the 32 (so Holm divides by the number actually tested). The nights counted are those in cells that took part, the same numbers the page shows. It reads "too few nights", never "no clear difference", since no test ran. *(Author's call, refined by the builder check.)*

## The section

Below the rows and their axis on the Sleep tab, before the temperature note.

```
How exercise lines up with your sleep
All nights since Jan 2024, each compared with nights on the same weekday in the same three months.

After lifting days (612 nights) vs. rest days (301)
  Deep sleep          +9 min
After late workouts, 8 pm or later (74) vs. earlier ones (590)
  Time asleep         −14 min
  Respiratory rate    +0.3 breaths/min
Nothing clear for: long workouts (205 vs. 201 nights), steps (298 vs. 301).
Too few nights for: wrist temperature after late workouts.

A difference shows only when it's too large to be chance. Resting heart rate is the next day's figure.
```

(Invented values.)

- A habit with at least one finding gets a heading with both groups' night counts, then its findings in the Sleep tab's row order. The counts on the heading are those of its first finding; each finding with different counts adds them in brackets.
- Habits with no findings share the "Nothing clear for:" line, each with its night counts (the largest counts among its tested measures), so every comparison still shows how many nights are behind it *(owner's honesty rule, part 1)*.
- Comparisons that weren't tested are named in a "Too few nights for:" line as "<measure> after <habit>", or just "<habit>" when none of its eight was tested. A habit can appear under a finding heading and in this line. *(Author's call, from the builder check: an untested measure must never sit under "Nothing clear".)*
- Values use the Sleep tab's formats (`src/format.ts`), signed: "+9 min", "−0.3 breaths/min", "+1 bpm". Wrist temperature follows the header's unit switch (°F with lb, °C with kg), as on the rows. Time asleep uses its own format ("+14 min" under an hour, "+1h05" over).
- **Without data:** no Health import shows nothing extra (the tab already shows the import help). The Hevy sample beside a real export reads "Sync your Hevy workouts to compare them with your sleep." An older `health.json` without stages still compares the measures it has, over the nights since Hevy's first workout.
- The section is built from data that doesn't change with the range or the unit, so it's computed once per load (unit only changes formatting). If it takes noticeable time, the rows show first and the section says "Comparing…" until it's ready.

## Sample data

`npm run sample` plants one clear effect in `public/data/sample-health.json` (for example, more deep sleep after sample lifting days) so the section shows a finding, and leaves the other habits as noise. The existing sample values for other measures don't change (part 1's separate seeded generator).

## Code layout

- `src/core/sleepCompare.ts` (new, pure): the habit groups, the cells, the weighted difference, the seeded shuffle test, Holm, and a result list the view renders. No DOM.
- `src/views/Sleep.tsx`: the section, fed the Training data and the Health days it already has.
- `src/format.ts`: signed formats for the differences.
- `scripts/` sample generator: the planted effect.

## Acceptance

- Unit tests (invented data): a planted difference is found with the right size and sign; data with no difference gives "no clear difference"; a weekday effect alone (rest days all on one weekday, and that weekday sleeps longer) doesn't show up as a lifting effect once matched, though it would unmatched; the steps habit matches on lifting; latest start counts on two-workout days; the thirds and their cut rule; the 20-night minimum; Holm's ordering and stop; the seeded result is the same twice; nights past `trainingCoverEnd` or on the export date are left out; nap-only days are left out; the Hevy sample beside a real export gives the sync message.
- **False findings check:** on 200 small invented datasets with no effect at all, at most 10% (20 of 200) show any finding. The method's nominal rate is 5%; the slack keeps a correct build from failing on an unlucky seed, and a failure is never fixed by changing the seed. The test may use fewer shuffles (1,000, the least at which Holm can still pass) and fewer nights than the page, to run in a few seconds. *(Author's call, from the builder check.)*
- The end-to-end test on the sample reaches the section and sees the planted finding, the "Nothing clear for" line, and the matching note; the unit switch changes a temperature finding's unit if one is shown. The sample's workouts start late in the UTC day, so the planted effect must survive the existing far-east time zone test (`e2e/activity.e2e.ts`), or the section's test pins a time zone.
- The section is ready within one second on the owner's laptop with the real data.
- **Checkpoint with the owner, before the PR.** The owner opens the Sleep tab on their real data. Claude, locally and without committing anything, shows them the findings and, for each, the unmatched difference beside the matched one, so they can see what the matching changed. The PR records only that the checkpoint was done, never findings or counts from the owner's data.

## Left to the builder

- Wording of the headings, the closing lines and the notes, within the shape above.
- Whether the shuffle runs on the main thread or in a worker, within the one-second budget.
- How the cells and shuffles are stored for speed.
- The random-number generator, as long as it is seeded and its output is fixed for given data.
- The sample's planted effect, as long as it's clear and the other habits are noise.
