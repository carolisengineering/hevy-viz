# Health workouts on the calendar (Apple Health, part 3b): design

**Status:** implemented in PR #25, merged 2026-11-28. Proposed and approved 2026-11-26.
**Scope:** one PR. The second half of Apple Health project 3 ("All activity on the calendar"). It builds on 3a (`docs/calendar-day-totals-design.md`), which ships first.
Choices are the author's unless marked as the owner's.

## Why

The owner wants to see the workouts they completed, beyond the Health app's one-year view, and wants steps and calories burned on the calendar *(owner, 2026-11-25)*. 3a puts each day's totals there. 3b adds each workout's own numbers: walks, yoga, swims and classes listed on their day, and the calories the Watch recorded during a lifting session shown on the Hevy session *(owner: "both")*.

## What the owner's export holds

Counts from a local, aggregate-only look at the owner's export and Hevy data on 2026-11-26. Nothing individual was printed or kept.

- About 3,000 Health workouts since 2022, written by five apps: Gentler Streak (about 1,470), Hevy (630), Lose It! (about 480), the Watch itself (about 340) and Strava (67).
- **Hevy's own copies** (630, 2022–2024) duplicate sessions already in `data/hevy.json`.
- **Recordings of a Hevy session:** about 730 Watch or Gentler Streak workouts (mostly "functional strength", plus 40 "mixed cardio" and a few others) overlap a Hevy workout by at least half. Since 2024, almost every Hevy session has exactly one such recording (2024: 273 of 300; 2025: 349 of 351; 2026: all 276); only one session in all has two.
- **No two non-Hevy workouts overlap each other.** Watch, Gentler Streak and Strava walks are separate walks, so there is no duplicate matching between apps.
- **Lose It!** entries (2022–2023) never overlap anything in time and look hand-logged. 110 of its 119 strength entries fall on a day with a Hevy workout. Most yoga (177 of 205) and cross-training (106 of 133) entries do too.
- Calories are on almost every Watch, Gentler Streak and Lose It! workout. Distance is on most walks. Steps per workout aren't recorded.

## Goals

- **Every workout from Health is on its calendar day** unless it's a duplicate of a Hevy session.
- **A dash under the day** marks a day with a non-lifting workout *(owner chose this over a ring or a letter)*.
- **The day panel lists those workouts** with type, start time, length, distance, estimated steps and calories, and which app recorded them.
- **Hevy sessions show the calories** the Watch recorded during them.
- **Estimated steps for walks** *(owner: "yes show estimated step count")*.

## Non-goals

- **Counting Health workouts as sessions** *(owner: "no")*. Lifting keeps the dots, the calendar summary (sessions, sessions a week, weeks trained, longest break) and the Overview's Consistency box. A day with only a walk is still a rest day in those numbers.
- **Heart rate, routes, splits,** or any workout detail beyond the numbers above.
- **Health workouts on other tabs,** or in MCP.
- **Matching between non-Hevy apps.** The data shows none is needed. If a future export has overlapping workouts from two apps, both are listed.
- **Extending the calendar before the first Hevy workout** (3a's rule stands).

## Anti-goals

- A lifting session shown twice: once from Hevy, once as "functional strength".
- Hevy edits or new sessions that need a re-import before they're matched.
- Device names (which can contain a person's name) in `data/health.json` or anywhere in the app.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | `npm run health` saves each non-Hevy workout as it is, with estimated steps. The app matches them to Hevy sessions when it loads (`src/core`). | Hevy syncs and Health exports happen on different schedules; matching in the app means a new or edited Hevy session is matched at once. A little matching work on each load (about 2,300 against 1,400). |
| B | `npm run health` also reads `data/hevy.json` and saves workouts already matched. | Simpler app, but the result is stale after every Hevy sync until the next export, and the importer depends on the Hevy file. |

*(Owner chose A.)* Steps per workout are estimated in the importer either way, since only the importer sees the raw step records.

## The import

`npm run health` also reads `Workout` elements from the same stream.

- **Hevy's copies are dropped** (`sourceName` "Hevy"). Hevy is the source of truth for lifting. That includes the 18 or so whose times no longer match a Hevy workout.
- Each other workout is saved under `workouts` in `data/health.json`:

```ts
interface HealthWorkout {
  type: string;        // the HKWorkoutActivityType name without its prefix, e.g. "Walking", "FunctionalStrengthTraining"
  app: string;         // "Apple Watch" for any Watch source; otherwise the source app's name ("Gentler Streak", "Strava", "Lose It!", "Fitness")
  start: string;       // ISO instant (UTC), from startDate with its offset
  end: string;         // ISO instant
  minutes: number;     // from duration, one decimal
  kcal?: number;       // WorkoutStatistics ActiveEnergyBurned sum, whole kcal; else the tag's totalEnergyBurned
  distance_km?: number;// WorkoutStatistics distance sum (walking/running, cycling or swimming), two decimals; else the tag's totalDistance
  steps?: number;      // estimated; only for on-foot types (Walking, Running, Hiking), and only when step records cover it
}
```

- **The app name, not the device name.** A Watch source is named after the device (for example "<name>'s Apple Watch"), so any source whose name ends in "Apple Watch" is saved as "Apple Watch". Other names are app names and are kept.
  - *Changed 2026-11-28 (final review):* a device can be renamed, or named in another language ("Apple Watch von <name>"), so the importer also learns device sources from step records, which only the person's own devices write with a device attached. A workout from a Watch source is saved as "Apple Watch", and one from an iPhone source as "iPhone". After an import, `npm run health` lists each app with its workout count, so a leaked name would show at once.
- **Estimated steps** use project 1's de-duplication rule at workout scale: for each source, add up its step records, each counted in proportion to how much of its time falls inside the workout. Take the largest source's total, rounded to the nearest 100. It's only for Walking, Running and Hiking, since steps during yoga or a swim mean little. A walk with no step records inside it has no `steps`. Both the step records and the workout window are read as wall time (`wallMs`), as project 1 does, so the estimate can be off only across a daylight-saving change or a time-zone change during the walk. *(Author's call, from the builder check: keeping offsets would cost memory for a rare edge.)*
- **Where kcal and distance come from:** the `WorkoutStatistics` child first (that's where the counts above came from, including every Lose It! entry); if there is none, the `totalEnergyBurned` / `totalDistance` attributes on the `<Workout>` tag, which older exports use. Neither: no field. Units go through the existing converters (`toKilocalories`, `toKilometers`). Missing is never zero. *(Author's call, from the builder check.)*
- **Workouts are sorted by `start`.** An older `health.json` without `workouts` still loads, with no workouts.
- **Limits stay as in project 1:** streaming, no XML library, and the whole import under two minutes on the owner's laptop. Step records come before workouts in the file, so the builder chooses how to keep what the estimate needs: keep the step records compactly, or make a second pass.

## Matching (in the app)

A pure function in `src/core` takes the health workouts and the Hevy workouts and decides, for each health workout, whether it's **part of a Hevy session** or **its own workout**:

1. **Part of a Hevy session:** it overlaps a Hevy workout by at least half of the shorter of the two. Every such workout is hidden. The one with the largest overlap gives the session its calories; the others, such as a short recovery logged inside the session, add nothing. *(Author's call: the export shows one recording per session in all but one case, so summing would only risk double counting.)*
   - **One recording over back-to-back sessions.** The checkpoint showed that one Watch recording often covers two or three Hevy workouts logged back to back (about 35 times in 2024, 62 in 2025 and 10 in 2026). Its calories are split among the sessions it is the best recording for, in proportion to the time it shares with each, so every session shows its share and nothing is counted twice *(owner: option A, 2026-11-28)*. A session the recording covers by less than half of the shorter of the two gets none of it.
2. **A second log of a Hevy session:** a Lose It! strength workout (`TraditionalStrengthTraining`) on a day with a Hevy workout is hidden and gives no calories, since its numbers were typed in by hand *(owner: "I think so, I don't know if I remember"; author's rule, kept in one place so it's easy to change)*.
3. **Everything else is its own workout,** listed on its day.

**Days:** a health workout's calendar day is its `start` in the viewer's time zone, the same rule Hevy workouts use, so the two always agree (rule 2 compares like with like, and a workout and the Hevy session it sits next to land on the same day). This can differ from project 1's wall-time days only for a workout recorded in another time zone. Matching itself uses instants, so time zones can't break it. *(Author's call, from the builder check.)*

## The calendar

- **The dash:** a short ink dash under the day number and dot, on any day in the window with at least one of its own workouts. It's drawn on rest days and training days alike, and on top of 3a's shading.
- **The legend** (3a's) gains "dash = other workout". The view-head note stays "dot size = working sets · shade = steps".
- **A day with its own workout is pickable,** like 3a's rest days with Health data.
- **Screen readers:** the day's label gains ", 1 other workout" or ", 2 other workouts".
- **The summary and the month captions don't change.** They count Hevy sessions only.

## The day panel

Workouts are listed oldest first, Hevy sessions and health workouts together:

```
Wed, Nov 19
13,900 steps · 6.2 mi · 46 min exercise · 720 kcal · 7h20 sleep     ← 3a's totals line

Walk                       7:45 am · 42 min · 2.1 mi · about 4,600 steps · 190 kcal
Apple Watch

Upper body                 6:10 pm · 58 min · 310 kcal                ← Hevy, calories from the Watch
Bench press 3 × 5 @ 135 lb · Row 3 × 8 @ 95 lb …
```

- **A health workout's heading** is a plain name for its type: Walk, Run, Hike, Swim, Yoga, Pilates, Functional strength, Strength training, Core training, High-intensity intervals, Cross training, Mixed cardio, Recovery, Cooldown, Flexibility, Gymnastics, Dance, Kickboxing, Paddling, Diving. Any other type reads "Workout". *(Author's call: the builder may adjust words, keeping them short.)*
- **Its detail line** has its start time (in the viewer's time zone, like Hevy's), length, then each of distance (km or mi), "about N steps" and kcal that it has.
- **Its second line** names the app, or "logged in Lose It!" for Lose It! entries, so hand-logged numbers are recognizable.
- **A Hevy session** gets "· N kcal" after its length when a recording was matched. Nothing changes when there's no match.
- "Rest day." shows only when the day has no workouts of either kind, with or without 3a's totals line above it; a day with only a walk lists the walk instead. *(Author's call: a day with a walk isn't empty. 3a's plan already keeps "Rest day." for a totals-only day.)*

## The rule for samples

- **Real Health beside the Hevy sample:** no health workouts and no calories on Hevy sessions, following 3a's rule.
- **The demo:** `npm run sample` adds made-up workouts to `public/data/sample-health.json`. These are walks, yoga and a few swims, plus a Watch recording with calories for most sample Hevy sessions after the sample Watch start (2025-06-02). They stay identical between runs, as in project 1.

## Code layout

- `scripts/health/`: workout parsing (start tag plus `WorkoutStatistics` children) and the step estimate, both pure and tested with small hand-written XML. They're wired into `importLines`.
- `src/core/types.ts`: `HealthWorkout`; `HealthDataset.workouts?: HealthWorkout[]`.
- `src/core/`: the matching function and the type-name table.
- `src/views/CalendarMonth.tsx`, `DayPanel.tsx`, `Calendar.tsx`: the dash, the listing and the legend line.
- `scripts/generate-sample.ts`: sample workouts.
- `docs/activity-history-design.md` gets a dated note that `health.json` now holds workouts. README gets a line on the calendar, plus `npm run health` now also reading workouts.

## Acceptance

- **Import unit tests:**
  - a Workout with calories and distance in miles (converted);
  - a Hevy-source workout (dropped);
  - a Watch source saved as "Apple Watch";
  - a workout with no statistics (no fields, not zeros);
  - a step estimate from two sources over a walk, including a record that half overlaps it (the larger source wins);
  - no steps for yoga;
  - an old-format `health.json` without `workouts` loading cleanly.
- **Matching unit tests:**
  - exactly half overlap (matched) and just under (not);
  - two recordings in one session (the larger overlap gives the calories, both hidden);
  - a recording overlapping two Hevy sessions (attached to the larger overlap);
  - Lose It! strength on a Hevy day (hidden) and on a non-Hevy day (listed);
  - Lose It! yoga on a Hevy day (listed);
  - a Hevy session across midnight.
- **End-to-end tests on the demo:**
  - a day with a walk shows the dash and the walk in the panel with "about … steps";
  - a matched Hevy session shows kcal;
  - a walk-only day is pickable;
  - real Health beside the Hevy sample shows no dashes;
  - the summary line is unchanged with and without health workouts.

  All run on desktop, phone and dark mode.
- **A checkpoint with the owner, after the importer and before the calendar work.** The owner runs `npm run health` on the real export. Claude, locally and without committing, prints the workouts and matches for five days spread over 2022–2026. The owner compares them with the Fitness app: the same workouts listed, calories exact, distance within 3%, and each lifting session's calories equal to the Watch recording's. Claude also prints aggregate counts (hidden, attached and listed, by year) to compare with the numbers above. The PR records only whether each check passed.
- The import still finishes in under two minutes on the owner's laptop, measured at the checkpoint.
- Order of work: the importer and the checkpoint can start any time; the calendar work starts after 3a has merged.

## Left to the builder

- How step records are kept for the estimate (compact arrays or a second pass), within the time limit.
- The dash's exact size and position, within DESIGN.md, and keeping it readable on every 3a shade.
- The exact type-name words.
- Function and prop names.
