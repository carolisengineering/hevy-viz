// Pure helpers for the Activity tab's daily health figures. No DOM.
// A day without a measure has no data; it is never counted as 0.
import { addDays, toLocalDay } from "./dates";
import { windowFor, type DateRange, type DayWindow } from "./ranges";
import type { Training } from "./training";
import type { HealthDataset, HealthDay, HevyDataset } from "./types";

export type MeasureId = "steps" | "distance" | "exercise" | "calories" | "sleep";

/** Every row of the Activity tab: training days from Hevy, the five Health measures, then weight and resting heart rate. */
export type ActivityMeasureId = "training" | MeasureId | "weight" | "heart-rate";

/** Every row of the Sleep tab. */
export type SleepMeasureId = "asleep" | "deep" | "rem" | "core" | "awake" | "heart-rate" | "respiratory" | "temperature";

export type HealthMeasureId = ActivityMeasureId | SleepMeasureId;

/** Why a measure's line starts after the window does. */
export type StartNote = "before your Watch" | "before your first workout" | "before sleep stages" | "before your Watch measured it";

/** A Health day, plus its training value when Hevy covers it: 7 on a training day and 0 on any other, so a month's average is days a week. */
export interface ActivityDay extends HealthDay {
  training_week?: number;
  /** Wrist temperature minus the median of all nights, °C. Derived by `sleepDays`, never stored. */
  temp_change_c?: number;
}

export interface HealthMeasure<Id extends HealthMeasureId = HealthMeasureId> {
  id: Id;
  key: keyof Omit<ActivityDay, "date">;
  label: string;
  /** The table of years' value column. */
  averageLabel: string;
  /** The table of years' count column. */
  daysLabel: string;
  /** Where the measure's line starts, when the window starts earlier. */
  startNote?: StartNote;
}

export type ActivityMeasure = HealthMeasure<ActivityMeasureId>;
export type SleepMeasure = HealthMeasure<SleepMeasureId>;

/** The five Health measures the Last 4 weeks card and the calendar's day totals show. */
export const MEASURES: readonly { id: MeasureId; key: keyof Omit<HealthDay, "date">; label: string }[] = [
  { id: "steps", key: "steps", label: "Steps per day" },
  { id: "distance", key: "distance_km", label: "Distance per day" },
  { id: "exercise", key: "exercise_min", label: "Exercise per day" },
  { id: "calories", key: "active_kcal", label: "Active calories per day" },
  { id: "sleep", key: "sleep_min", label: "Sleep per night" },
];

const WATCH_MEASURES: ReadonlySet<ActivityMeasureId> = new Set(["exercise", "calories", "heart-rate"]);
const daily = (m: (typeof MEASURES)[number]): ActivityMeasure => ({
  ...m,
  averageLabel: "Daily average",
  daysLabel: "Days with data",
  ...(WATCH_MEASURES.has(m.id) && { startNote: "before your Watch" as const }),
});

/** The Activity tab's rows, in order. */
export const ACTIVITY_MEASURES: readonly ActivityMeasure[] = [
  { id: "training", key: "training_week", label: "Training days per week", averageLabel: "Days a week", daysLabel: "Days covered", startNote: "before your first workout" },
  ...MEASURES.map(daily),
  { id: "weight", key: "weight_kg", label: "Body weight", averageLabel: "Average", daysLabel: "Days with data" },
  { id: "heart-rate", key: "resting_hr", label: "Resting heart rate", averageLabel: "Average", daysLabel: "Days with data", startNote: "before your Watch" },
];

const nightly = { averageLabel: "Average", daysLabel: "Nights with data" } as const;
const stage = (id: SleepMeasureId, key: SleepMeasure["key"], label: string): SleepMeasure => ({ id, key, label, ...nightly, startNote: "before sleep stages" });
const restingHeartRate = ACTIVITY_MEASURES.find((m) => m.id === "heart-rate")!;

/** The Sleep tab's rows, in order. */
export const SLEEP_MEASURES: readonly SleepMeasure[] = [
  { id: "asleep", key: "sleep_min", label: "Time asleep", ...nightly },
  stage("deep", "deep_min", "Deep sleep"),
  stage("rem", "rem_min", "REM sleep"),
  stage("core", "core_min", "Core sleep"),
  stage("awake", "awake_min", "Awake"),
  { ...restingHeartRate, id: "heart-rate", ...nightly },
  { id: "respiratory", key: "resp_rate", label: "Respiratory rate", ...nightly, startNote: "before your Watch" },
  { id: "temperature", key: "temp_change_c", label: "Wrist temperature", ...nightly, startNote: "before your Watch measured it" },
];

// Heart rate is in both lists with the same key.
const KEYS = new Map<HealthMeasureId, HealthMeasure["key"]>([...ACTIVITY_MEASURES, ...SLEEP_MEASURES].map((m) => [m.id, m.key]));
const keyOf = (measure: HealthMeasureId) => KEYS.get(measure)!;

/** The middle value, or the mean of the middle two; null for none. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** The Sleep tab's days: each night with a wrist temperature also gets its change from the median of every night in the file, so the usual doesn't move with the range. */
export function sleepDays(days: readonly HealthDay[]): ActivityDay[] {
  const usual = median(days.flatMap((d) => (d.wrist_temp_c === undefined ? [] : [d.wrist_temp_c])));
  return days.map((d) => (d.wrist_temp_c === undefined || usual === null ? d : { ...d, temp_change_c: d.wrist_temp_c - usual }));
}

export interface MonthAverage {
  month: string; // "YYYY-MM"
  value: number;
  days: number;
}

/** Days inside `w` that have a value for `measure`, with that value. */
function valuesIn(days: readonly ActivityDay[], measure: HealthMeasureId, w: DayWindow): { date: string; value: number }[] {
  const key = keyOf(measure);
  const out: { date: string; value: number }[] = [];
  for (const d of days) {
    const value = d[key];
    if (value != null && d.date >= w.from && d.date <= w.to) out.push({ date: d.date, value });
  }
  return out;
}

/** Averages over days with a value, grouped by the first `length` characters of the date. */
function groupAverages(values: { date: string; value: number }[], length: number) {
  const groups = new Map<string, { sum: number; days: number }>();
  for (const { date, value } of values) {
    const key = date.slice(0, length);
    const g = groups.get(key) ?? { sum: 0, days: 0 };
    g.sum += value;
    g.days += 1;
    groups.set(key, g);
  }
  return [...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, g]) => ({ key, value: g.sum / g.days, days: g.days }));
}

/** Average per calendar month over days in `w` with a value. A month with no values is left out. */
export function monthlyAverages(days: readonly ActivityDay[], measure: HealthMeasureId, w: DayWindow): MonthAverage[] {
  return groupAverages(valuesIn(days, measure, w), 7).map(({ key, value, days }) => ({ month: key, value, days }));
}

export interface YearAverage {
  year: string;
  value: number;
  days: number;
  partialFrom?: string;
  partialTo?: string;
}

/**
 * Average per calendar year. `partialTo` is the window's end when it falls inside that year,
 * and `partialFrom` where the year's coverage starts when that is after its first day: the window's
 * start, or the measure's own first day when that is later (exercise before the Watch).
 */
export function yearlyAverages(
  days: readonly ActivityDay[],
  measure: HealthMeasureId,
  w: DayWindow,
): YearAverage[] {
  const first = firstDayOf(days, measure);
  const from = first != null && first > w.from ? first : w.from;
  return groupAverages(valuesIn(days, measure, w), 4).map(({ key, value, days }) => ({
    year: key,
    value,
    days,
    ...(from.slice(0, 4) === key && from > `${key}-01-01` && { partialFrom: from }),
    ...(w.to.slice(0, 4) === key && w.to < `${key}-12-31` && { partialTo: w.to }),
  }));
}

/** Average over days in `w` with a value; null when there are none. */
export function windowAverage(days: readonly ActivityDay[], measure: HealthMeasureId, w: DayWindow): number | null {
  const values = valuesIn(days, measure, w);
  return values.length === 0 ? null : values.reduce((sum, v) => sum + v.value, 0) / values.length;
}

/** The most recent month before the one containing `endDay` that has any value. */
export function latestCompleteMonth(days: readonly ActivityDay[], measure: HealthMeasureId, endDay: string): MonthAverage | null {
  const months = monthlyAverages(days, measure, { from: "", to: addDays(`${endDay.slice(0, 7)}-01`, -1) });
  return months.at(-1) ?? null;
}

/** The first day with a value for `measure`, or null. Days are ascending. */
export function firstDayOf(days: readonly ActivityDay[], measure: HealthMeasureId): string | null {
  const key = keyOf(measure);
  return days.find((d) => d[key] != null)?.date ?? null;
}

/** Per year in `w`: its last month's average minus its first month's; null for a year with only one month. */
export function yearlyChange(days: readonly ActivityDay[], measure: HealthMeasureId, w: DayWindow): Map<string, number | null> {
  const byYear = new Map<string, MonthAverage[]>();
  for (const m of monthlyAverages(days, measure, w)) {
    const year = m.month.slice(0, 4);
    byYear.set(year, [...(byYear.get(year) ?? []), m]);
  }
  return new Map([...byYear].map(([year, months]) => [year, months.length < 2 ? null : months.at(-1)!.value - months[0]!.value]));
}

/** Whether Hevy's workouts may sit beside the Health data: invented sample workouts never sit beside a real export. */
export function trainingBesideHealth(trainingSource: HevyDataset["source"], healthSource: HealthDataset["source"]): boolean {
  return !(trainingSource === "sample" && healthSource === "apple-health");
}

/**
 * The last day the training data speaks for. The sample's own last day; for real data, the earlier of
 * the range's end and the last sync, so weeks since a stale sync aren't counted as rest. Null when the
 * sync time can't be read.
 */
export function trainingCoverEnd(training: Training, timeZone: string): string | null {
  if (training.data.source === "sample") return training.endDay;
  const synced = training.data.synced_at;
  if (Number.isNaN(Date.parse(synced))) return null;
  const syncDay = toLocalDay(synced, timeZone);
  return syncDay < training.endDay ? syncDay : training.endDay;
}

/** `days` with `training_week` on every day from the first workout to `coverEnd`: 7 on a training day, 0 otherwise. Sorted by date. */
export function withTrainingWeek(days: readonly HealthDay[], training: Training, coverEnd: string | null): ActivityDay[] {
  if (coverEnd === null || training.days.size === 0) return [...days];
  const rows = new Map<string, ActivityDay>(days.map((d) => [d.date, d]));
  for (let date = training.firstDay; date <= coverEnd; date = addDays(date, 1)) {
    rows.set(date, { ...rows.get(date), date, training_week: training.days.has(date) ? 7 : 0 });
  }
  return [...rows.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** The Activity tab's days: the Health days, with training days from Hevy wherever its workouts may sit beside them. */
export function activityDays(health: HealthDataset, training: Training, timeZone: string): ActivityDay[] {
  const coverEnd = trainingBesideHealth(training.data.source, health.source) ? trainingCoverEnd(training, timeZone) : null;
  return withTrainingWeek(health.days, training, coverEnd);
}

/** The days `range` covers ending on `endDay`; all time starts at the first health day. */
export function healthWindow(range: DateRange, endDay: string, days: readonly HealthDay[]): DayWindow {
  return windowFor(range, endDay, days[0]?.date ?? "");
}

/**
 * The end day for health views. Normally the earlier of the Hevy end day and the export's date:
 * the export is a manual file that can be weeks older than today, and days after it have no data
 * yet, so they must not count as complete months or extend a partial year. The exception is a real
 * export beside the Hevy sample, whose end day is frozen at the sample's last workout and says
 * nothing about the export; there the view ends on the export date.
 */
export function healthEndDay(hevyEndDay: string, data: HealthDataset, hevyIsSample: boolean): string {
  if (hevyIsSample && data.source === "apple-health") return data.export_date;
  return hevyEndDay < data.export_date ? hevyEndDay : data.export_date;
}

/** The stretch's length: four whole weeks, so each weekday appears four times. */
const STRETCH_DAYS = 28;
/** The usual: the year just before the stretch. */
const USUAL_DAYS = 365;
/** Days with a value needed before a comparison is made, in the stretch and in the usual. */
const MIN_STRETCH_DAYS = 14;
const MIN_USUAL_DAYS = 90;

export type StretchRowId = "training" | MeasureId;
export type StretchStatus = "compared" | "not-enough-data" | "not-synced";

export interface StretchRow {
  id: StretchRowId;
  /** Training: days a week. A health measure: the average per day with a value. */
  recent: number | null;
  usual: number | null;
  status: StretchStatus;
}

export interface RecentStretch {
  from: string; // first day of the 28
  to: string; // the last complete day
  usualFrom: string;
  usualTo: string; // the day before `from`
  /** Training first (left out for a real export beside the Hevy sample), then the measures in MEASURES order. */
  rows: StretchRow[];
}

/** Days from `from` to `to`, inclusive; 0 when `to` is before `from`. Counts calendar days, so time zones can't shift it. */
function daysBetween(from: string, to: string): number {
  let n = 0;
  for (let day = from; day <= to; day = addDays(day, 1)) n++;
  return n;
}

function meanIn(days: readonly HealthDay[], measure: MeasureId, w: DayWindow): { mean: number | null; days: number } {
  const values = valuesIn(days, measure, w);
  return { mean: values.length === 0 ? null : values.reduce((sum, v) => sum + v.value, 0) / values.length, days: values.length };
}

function trainingRow(training: Training, s: Omit<RecentStretch, "rows">, timeZone: string): StretchRow {
  // A sync time that can't be read is treated as no sync, rather than crashing the tab.
  const synced = training.data.synced_at;
  if (training.data.source === "hevy" && (Number.isNaN(Date.parse(synced)) || toLocalDay(synced, timeZone) < s.to)) {
    return { id: "training", recent: null, usual: null, status: "not-synced" };
  }
  const count = (from: string, to: string) => {
    let n = 0;
    for (const day of training.days.keys()) if (day >= from && day <= to) n++;
    return n;
  };
  const recent = count(s.from, s.to) / (STRETCH_DAYS / 7);
  const usualFrom = training.firstDay > s.usualFrom ? training.firstDay : s.usualFrom;
  const spanDays = daysBetween(usualFrom, s.usualTo);
  const usual = spanDays === 0 ? null : count(usualFrom, s.usualTo) / (spanDays / 7);
  const enough = training.days.size > 0 && training.firstDay <= s.from && spanDays >= MIN_USUAL_DAYS;
  return { id: "training", recent, usual, status: enough ? "compared" : "not-enough-data" };
}

/**
 * The last four complete weeks against the year before them, for training days and each health measure.
 * The stretch ends on the earlier of the health views' end day and the day before the export, which the
 * export itself cuts short. Training uses the same dates, so every row describes the same weeks.
 */
export function recentStretch(health: HealthDataset, training: Training, timeZone: string): RecentStretch {
  const hevyIsSample = training.data.source === "sample";
  const endDay = healthEndDay(training.endDay, health, hevyIsSample);
  const lastComplete = addDays(health.export_date, -1);
  const to = endDay < lastComplete ? endDay : lastComplete;
  const from = addDays(to, -(STRETCH_DAYS - 1));
  const usualTo = addDays(from, -1);
  const dates = { from, to, usualFrom: addDays(usualTo, -(USUAL_DAYS - 1)), usualTo };

  const rows: StretchRow[] = [];
  // Sample workouts never sit beside a real export.
  if (trainingBesideHealth(training.data.source, health.source)) rows.push(trainingRow(training, dates, timeZone));
  for (const { id } of MEASURES) {
    const recent = meanIn(health.days, id, { from, to });
    const usual = meanIn(health.days, id, { from: dates.usualFrom, to: usualTo });
    const enough = recent.days >= MIN_STRETCH_DAYS && usual.days >= MIN_USUAL_DAYS && usual.mean! > 0;
    rows.push({ id, recent: recent.mean, usual: usual.mean, status: enough ? "compared" : "not-enough-data" });
  }
  return { ...dates, rows };
}

/** A day's steps band for the calendar: 1–6 by fixed step counts, 0 when there are no steps. */
export type StepBand = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** The lowest step count of bands 1–6. */
export const STEP_BAND_FLOORS: readonly number[] = [0, 5000, 7500, 10000, 15000, 20000];

export function stepBand(steps: number | undefined): StepBand {
  if (steps === undefined) return 0;
  let band = 1;
  while (band < STEP_BAND_FLOORS.length && steps >= STEP_BAND_FLOORS[band]!) band++;
  return band as StepBand;
}

/** The Health days keyed by date. With `exportDate`, the export day and any after it are left out: they're cut short, not low. */
export function healthByDay(days: readonly HealthDay[], exportDate?: string): Map<string, HealthDay> {
  return new Map(days.filter((d) => exportDate === undefined || d.date < exportDate).map((d) => [d.date, d]));
}
