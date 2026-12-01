// Generates two years of believable training and daily activity data so the dashboard can be
// demoed publicly without exposing anyone's real workouts.
// Usage: npm run sample
import { mkdir, writeFile } from "node:fs/promises";
import { MS_PER_DAY } from "../src/core/dates.ts";
import type { HealthDataset, HealthDay, HealthWorkout, HevyDataset, HevyExercise, HevyExerciseTemplate, HevyWorkout } from "../src/core/types.ts";

/** Seeded linear congruential PRNG so the sample is stable between runs. */
function makeRng(seed: number): () => number {
  return () => (seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32;
}

interface LiftSpec {
  title: string;
  primary: string;
  secondary: readonly string[];
  /** Working weight on day one, kg. */
  startKg: number;
  /** Rough gain over the first year, kg; it tapers after that. */
  gainKgPerYear: number;
}

// One entry per lift: its Hevy template and its progression, kept together.
const LIFTS = {
  bench: { title: "Bench Press (Barbell)", primary: "chest", secondary: ["triceps", "shoulders"], startKg: 50, gainKgPerYear: 15 },
  squat: { title: "Squat (Barbell)", primary: "quadriceps", secondary: ["glutes"], startKg: 70, gainKgPerYear: 30 },
  deadlift: { title: "Deadlift (Barbell)", primary: "hamstrings", secondary: ["lower_back", "glutes"], startKg: 90, gainKgPerYear: 35 },
  ohp: { title: "Overhead Press (Barbell)", primary: "shoulders", secondary: ["triceps"], startKg: 32.5, gainKgPerYear: 8 },
  row: { title: "Bent Over Row (Barbell)", primary: "upper_back", secondary: ["biceps"], startKg: 50, gainKgPerYear: 15 },
  pullup: { title: "Lat Pulldown (Cable)", primary: "lats", secondary: ["biceps"], startKg: 45, gainKgPerYear: 15 },
} as const satisfies Record<string, LiftSpec>;

type LiftId = keyof typeof LIFTS;

const templates: HevyExerciseTemplate[] = Object.entries(LIFTS).map(([id, l]) => ({
  id,
  title: l.title,
  type: "weight_reps",
  primary_muscle_group: l.primary,
  secondary_muscle_groups: [...l.secondary],
}));

/** Four-day upper/lower rotation. A typo in a lift id fails type-checking. */
const ROTATION: ReadonlyArray<readonly [title: string, lifts: readonly LiftId[]]> = [
  ["Upper A", ["bench", "row", "ohp"]],
  ["Lower A", ["squat", "deadlift"]],
  ["Upper B", ["ohp", "pullup", "bench"]],
  ["Lower B", ["deadlift", "squat"]],
];

const TRAINING_WEEKDAYS = [1, 2, 4, 5]; // Mon/Tue/Thu/Fri (getUTCDay)
const SKIP_CHANCE = 0.12;
const WORKING_SETS = 3;
const SESSION_MINUTES = 60;
const MS_PER_MINUTE = 60_000;
const BEGIN = new Date("2024-11-18T00:00:00Z");
const END = new Date("2026-11-13T00:00:00Z");

const rand = makeRng(42);
const roundToPlate = (kg: number) => Math.round(kg / 2.5) * 2.5;

function workingWeight(id: LiftId, years: number, dip: number): number {
  const { startKg, gainKgPerYear } = LIFTS[id];
  const trend = startKg + gainKgPerYear * years * (1 - years * 0.15);
  const dayToDayNoise = 0.97 + rand() * 0.06;
  return roundToPlate(trend * dip * dayToDayNoise);
}

function makeExercise(id: LiftId, index: number, years: number, dip: number): HevyExercise {
  const working = workingWeight(id, years, dip);
  const topReps = 5 + Math.floor(rand() * 4);
  const sets = [
    { index: 0, type: "warmup" as const, weight_kg: roundToPlate(working * 0.5), reps: 10 },
    ...Array.from({ length: WORKING_SETS }, (_, i) => ({
      index: i + 1,
      type: "normal" as const,
      weight_kg: working,
      reps: Math.max(3, topReps - i), // fatigue: one fewer rep each set
    })),
  ];
  return { index, title: LIFTS[id].title, exercise_template_id: id, sets };
}

const workouts: HevyWorkout[] = [];
let rotation = 0;

for (let d = new Date(BEGIN); d < END; d.setUTCDate(d.getUTCDate() + 1)) {
  if (!TRAINING_WEEKDAYS.includes(d.getUTCDay())) continue;
  if (rand() < SKIP_CHANCE) continue;
  const years = (d.getTime() - BEGIN.getTime()) / (365 * MS_PER_DAY);
  // A deload-ish dip around month 9 makes the chart honest-looking.
  const dip = years > 0.7 && years < 0.8 ? 0.9 : 1;
  const [title, lifts] = ROTATION[rotation++ % ROTATION.length];
  const exercises = lifts.map((id, index) => makeExercise(id, index, years, dip));

  const startTime = new Date(d);
  startTime.setUTCHours(17, Math.floor(rand() * 60));
  workouts.push({
    id: `sample-${workouts.length}`,
    title,
    start_time: startTime.toISOString(),
    end_time: new Date(startTime.getTime() + SESSION_MINUTES * MS_PER_MINUTE).toISOString(),
    exercises,
  });
}

const dataset: HevyDataset = { source: "sample", synced_at: new Date().toISOString(), workouts, exercise_templates: templates };
await mkdir("public/data", { recursive: true });
await writeFile("public/data/sample.json", JSON.stringify(dataset));
console.log(`Saved ${workouts.length} sample workouts → public/data/sample.json`);

// Daily Apple Health figures, from their own seeded generator so the workouts above never change.
const HEALTH_BEGIN = new Date("2024-11-14T00:00:00Z");
const HEALTH_END = new Date("2026-11-13T00:00:00Z");
const WATCH_START = "2025-06-02";
const NOT_WORN_CHANCE = 1 / 12;
const healthRand = makeRng(7);
const between = (lo: number, hi: number) => lo + healthRand() * (hi - lo);

const days: HealthDay[] = [];
for (let d = new Date(HEALTH_BEGIN); d <= HEALTH_END; d.setUTCDate(d.getUTCDate() + 1)) {
  const date = d.toISOString().slice(0, 10);
  const weekend = d.getUTCDay() === 0 || d.getUTCDay() === 6;
  const trained = TRAINING_WEEKDAYS.includes(d.getUTCDay());
  const steps = Math.round(between(5500, 9500) * (weekend ? 1.15 : 1));
  const day: HealthDay = { date, steps, distance_km: Math.round(steps * between(0.00068, 0.00076) * 100) / 100 };
  if (date >= WATCH_START) {
    if (healthRand() >= NOT_WORN_CHANCE) {
      day.exercise_min = Math.round(between(8, 25) + (trained ? between(30, 45) : 0));
      day.active_kcal = Math.round(day.exercise_min * between(5, 7) + between(150, 250));
    }
    day.sleep_min = Math.round(between(380, 500));
  }
  days.push(day);
}

// Body weight and resting heart rate, from their own seeded generator so the figures above never change.
// Weight on about 5 days in 6, drifting from about 72 kg down 2 kg over the two years, with two gaps of 8–12 days.
// Resting heart rate starts with the Watch.
const bodyRand = makeRng(13);
const bodyBetween = (lo: number, hi: number) => lo + bodyRand() * (hi - lo);
const WEIGHT_GAPS = [
  { from: "2025-03-10", days: 9 },
  { from: "2026-02-16", days: 12 },
];
const inWeightGap = (date: string) =>
  WEIGHT_GAPS.some((g) => {
    const start = Date.parse(`${g.from}T00:00:00Z`);
    const t = Date.parse(`${date}T00:00:00Z`);
    return t >= start && t < start + g.days * MS_PER_DAY;
  });
days.forEach((day, i) => {
  const weighed = bodyRand() < 5 / 6;
  const kg = 72 - (2 * i) / (days.length - 1) + bodyBetween(-0.6, 0.6);
  if (weighed && !inWeightGap(day.date)) day.weight_kg = Math.round(kg * 100) / 100;
  if (day.date >= WATCH_START) day.resting_hr = Math.round(bodyBetween(56, 62));
});

// Sleep stages, respiratory rate and wrist temperature, from their own seeded generator so the figures above never change.
// Respiratory rate starts with the Watch, stages with a later watchOS, and wrist temperature with a newer Watch.
const STAGES_START = "2025-10-06";
const WRIST_TEMP_START = "2026-03-02";
const sleepRand = makeRng(17);
const sleepBetween = (lo: number, hi: number) => lo + sleepRand() * (hi - lo);
for (const day of days) {
  if (day.sleep_min === undefined) continue;
  if (day.date >= WATCH_START && sleepRand() < 11 / 12) day.resp_rate = Math.round(sleepBetween(13.4, 16.2) * 10) / 10;
  if (day.date >= STAGES_START && sleepRand() < 14 / 15) {
    day.deep_min = Math.round(day.sleep_min * sleepBetween(0.1, 0.16));
    day.rem_min = Math.round(day.sleep_min * sleepBetween(0.18, 0.25));
    day.core_min = Math.round(day.sleep_min - day.deep_min - day.rem_min - sleepBetween(0, 15));
    day.awake_min = Math.round(sleepBetween(5, 35));
  }
  if (day.date >= WRIST_TEMP_START && sleepRand() < 9 / 10) day.wrist_temp_c = Math.round(sleepBetween(35.0, 35.6) * 100) / 100;
}

// A planted effect so the Sleep tab's comparisons show a finding: 25 more minutes of deep sleep on
// nights after a sample workout. Fixed, so nothing above changes but deep sleep.
const liftedDays = new Set(workouts.map((w) => w.start_time.slice(0, 10)));
for (const day of days) {
  const before = new Date(Date.parse(`${day.date}T00:00:00Z`) - MS_PER_DAY).toISOString().slice(0, 10);
  if (day.deep_min !== undefined && liftedDays.has(before)) day.deep_min += 25;
}

// Health workouts, from a third seeded generator so the days above never change.
// Own workouts run 14:00–16:30 UTC; sample sessions start at 17:00 UTC, so they never overlap.
const workoutRand = makeRng(11);
const span = (lo: number, hi: number) => lo + workoutRand() * (hi - lo);
const YOGA_END = "2025-05-31";
const healthWorkouts: HealthWorkout[] = [];
const iso = (ms: number) => new Date(ms).toISOString();
const own = (date: string, type: string, app: string, minutes: number, extra: Partial<HealthWorkout> = {}) => {
  const start = Date.parse(`${date}T14:00:00Z`) + Math.floor(span(0, 60)) * MS_PER_MINUTE;
  healthWorkouts.push({ type, app, start: iso(start), end: iso(start + minutes * MS_PER_MINUTE), minutes, ...extra });
};
let walks = 0;
for (let d = new Date(HEALTH_BEGIN); d <= HEALTH_END; d.setUTCDate(d.getUTCDate() + 1)) {
  const date = d.toISOString().slice(0, 10);
  const roll = workoutRand();
  if (date >= WATCH_START && roll < 1 / 30) {
    own(date, "Swimming", "Apple Watch", Math.round(span(30, 45)), { distance_km: Math.round(span(0.5, 1.5) * 100) / 100, kcal: Math.round(span(200, 350)) });
  } else if (date <= YOGA_END && roll < 1 / 30 + 1 / 14) {
    own(date, "Yoga", "Lose It!", Math.round(span(30, 60)), { kcal: Math.round(span(60, 150)) });
  } else if (roll < 1 / 30 + 1 / 14 + 3 / 7) {
    const km = Math.round(span(2.5, 5) * 100) / 100;
    const watch = walks++ % 2 === 0;
    const walk: Partial<HealthWorkout> = { distance_km: km, steps: Math.round((km * 1350) / 100) * 100 };
    if (watch) walk.kcal = Math.round(span(90, 260));
    own(date, "Walking", watch ? "Apple Watch" : "Strava", Math.round(span(25, 60)), walk);
  }
}
for (const w of workouts) {
  if (w.start_time < WATCH_START) continue;
  const start = Date.parse(w.start_time) + Math.round(span(1, 3)) * MS_PER_MINUTE;
  const end = Date.parse(w.end_time) - Math.round(span(1, 3)) * MS_PER_MINUTE;
  healthWorkouts.push({
    type: "FunctionalStrengthTraining",
    app: "Apple Watch",
    start: iso(start),
    end: iso(end),
    minutes: (end - start) / MS_PER_MINUTE,
    kcal: Math.round(span(180, 380)),
  });
}
healthWorkouts.sort((a, b) => a.start.localeCompare(b.start));

const health: HealthDataset = { source: "sample", imported_at: "2026-11-13T00:00:00.000Z", export_date: "2026-11-13", days, workouts: healthWorkouts };
await writeFile("public/data/sample-health.json", JSON.stringify(health));
console.log(`Saved ${days.length} sample health days and ${healthWorkouts.length} workouts → public/data/sample-health.json`);
