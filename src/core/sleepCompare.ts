// How exercise lines up with sleep: the nights after four exercise habits, compared with
// matched nights (same weekday, same three months of the same year). Pure: no DOM, no fetch.
import { addDays, localMinuteOfDay, parseDay, toLocalDay } from "./dates";
import { SLEEP_MEASURES, sleepDays, trainingBesideHealth, trainingCoverEnd, type ActivityDay, type SleepMeasureId } from "./health";
import type { Training } from "./training";
import type { HealthDataset } from "./types";

export type HabitId = "lifting" | "late" | "long" | "steps";

/** The habits, in the order the Sleep tab lists them. */
export const HABITS: readonly HabitId[] = ["lifting", "late", "long", "steps"];

/** A workout starting at this local minute or later is late (8 pm). */
export const LATE_FROM = 20 * 60;

/** Minutes asleep a night needs to count; less is a nap-only day. */
export const MIN_ASLEEP = 180;

/** An exercise day D and the night after it (the Health day D+1). */
export interface CompareNight {
  day: string;
  night: ActivityDay;
  lifted: boolean;
  /** The latest workout start on D, in minutes after local midnight; lifting days only. */
  latestStart?: number;
  /** Time lifting on D; lifting days with a usable length only. */
  liftMinutes?: number;
  /** Day D's steps, when the Health data has them. */
  steps?: number;
}

/**
 * The nights the comparisons use, ascending by day. D counts from Hevy's first workout day to
 * `coverEnd`, the night after D must be before the export date (that night may be cut short) and
 * have at least MIN_ASLEEP minutes asleep, and nothing before the first night with sleep stages
 * counts, so every comparison comes from one era of sleep tracking.
 */
export function comparisonNights(days: readonly ActivityDay[], training: Training, coverEnd: string, exportDate: string, timeZone: string): CompareNight[] {
  const rows = new Map(days.map((d) => [d.date, d]));
  const firstStaged = days.find((d) => d.deep_min !== undefined)?.date;
  const latest = new Map<string, number>();
  for (const w of training.data.workouts) {
    const day = toLocalDay(w.start_time, timeZone);
    const minute = localMinuteOfDay(w.start_time, timeZone);
    if (minute > (latest.get(day) ?? -1)) latest.set(day, minute);
  }
  const nights: CompareNight[] = [];
  for (const d of days) {
    const day = addDays(d.date, -1);
    if (day < training.firstDay || day > coverEnd || d.date >= exportDate) continue;
    if (firstStaged !== undefined && d.date < firstStaged) continue;
    if (d.sleep_min === undefined || d.sleep_min < MIN_ASLEEP) continue;
    const load = training.days.get(day);
    const steps = rows.get(day)?.steps;
    nights.push({
      day,
      night: d,
      lifted: load !== undefined,
      ...(load && { latestStart: latest.get(day) }),
      ...(load && load.minutes > 0 && { liftMinutes: load.minutes }),
      ...(steps !== undefined && { steps }),
    });
  }
  return nights.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/** The matching cell of an exercise day: its weekday and the quarter of its year, e.g. "1|2025-Q2". */
export function cellOf(day: string): string {
  const quarter = Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1;
  return `${parseDay(day).getUTCDay()}|${day.slice(0, 4)}-Q${quarter}`;
}

/** The one-third and two-thirds points, interpolated; null for fewer than 3 values or no spread. */
export function thirdCuts(values: readonly number[]): { low: number; high: number } | null {
  if (values.length < 3) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const at = (p: number) => {
    const pos = p * (sorted.length - 1);
    const i = Math.floor(pos);
    return i + 1 < sorted.length ? sorted[i]! + (sorted[i + 1]! - sorted[i]!) * (pos - i) : sorted[i]!;
  };
  const low = at(1 / 3);
  const high = at(2 / 3);
  return low === high ? null : { low, high };
}

/** A night in one of a habit's two groups: a is the habit's side (lifted, late, long, high steps). */
export interface Grouped {
  cell: string;
  group: "a" | "b";
  night: ActivityDay;
}

/** Splits nights by thirds of `value`, among the nights that have it; the middle third is left out. */
function byThirds(nights: readonly CompareNight[], value: (n: CompareNight) => number | undefined, cell: (n: CompareNight) => string): Grouped[] {
  const cuts = thirdCuts(nights.flatMap((n) => (value(n) === undefined ? [] : [value(n)!])));
  if (!cuts) return [];
  return nights.flatMap((n): Grouped[] => {
    const v = value(n);
    if (v === undefined) return [];
    if (v > cuts.high) return [{ cell: cell(n), group: "a", night: n.night }];
    if (v < cuts.low) return [{ cell: cell(n), group: "b", night: n.night }];
    return [];
  });
}

/** The two groups a habit compares, each night with its matching cell. */
export function habitGroups(nights: readonly CompareNight[], habit: HabitId): Grouped[] {
  const plain = (n: CompareNight) => cellOf(n.day);
  switch (habit) {
    case "lifting":
      return nights.map((n) => ({ cell: plain(n), group: n.lifted ? "a" : "b", night: n.night }));
    case "late":
      return nights.flatMap((n): Grouped[] =>
        n.latestStart === undefined ? [] : [{ cell: plain(n), group: n.latestStart >= LATE_FROM ? "a" : "b", night: n.night }],
      );
    case "long":
      return byThirds(nights, (n) => n.liftMinutes, plain);
    case "steps":
      return byThirds(nights, (n) => n.steps, (n) => `${plain(n)}|${n.lifted ? "lift" : "rest"}`);
  }
}

/** One cell's values of a sleep measure, by group. */
export interface CellValues {
  a: number[];
  b: number[];
}

/** A matched difference (a minus b) and the nights behind it, in cells where both groups occur. */
export interface Matched {
  difference: number;
  nightsA: number;
  nightsB: number;
}

const mean = (values: readonly number[]): number => values.reduce((s, v) => s + v, 0) / values.length;

/**
 * The weighted average of each cell's gap (mean of a minus mean of b), each cell weighted by
 * n_a·n_b/(n_a+n_b), over cells with nights in both groups. Null when no cell has both.
 */
export function matchedDifference(cells: ReadonlyMap<string, CellValues>): Matched | null {
  let sum = 0;
  let weights = 0;
  let nightsA = 0;
  let nightsB = 0;
  for (const { a, b } of cells.values()) {
    if (a.length === 0 || b.length === 0) continue;
    const w = (a.length * b.length) / (a.length + b.length);
    sum += w * (mean(a) - mean(b));
    weights += w;
    nightsA += a.length;
    nightsB += b.length;
  }
  return weights === 0 ? null : { difference: sum / weights, nightsA, nightsB };
}

/** mulberry32: a small seeded generator, so the page shows the same result for the same data. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/**
 * How often chance alone gives a matched difference at least as large as the real one, either way:
 * within each cell with both groups, which nights are a is reshuffled (keeping n_a) `shuffles` times.
 * p = (k + 1) / (shuffles + 1), counting the real one.
 */
export function shuffleP(cells: ReadonlyMap<string, CellValues>, shuffles: number, seed: number): number {
  const real = matchedDifference(cells);
  if (!real) return 1;
  const taking = [...cells.values()].filter(({ a, b }) => a.length > 0 && b.length > 0);
  const values = taking.map(({ a, b }) => Float64Array.from([...a, ...b]));
  const nA = taking.map(({ a }) => a.length);
  const nB = taking.map(({ b }) => b.length);
  const totals = values.map((v) => v.reduce((s, x) => s + x, 0));
  const weights = taking.map((_, i) => (nA[i]! * nB[i]!) / (nA[i]! + nB[i]!));
  const weightSum = weights.reduce((s, w) => s + w, 0);
  const bar = Math.abs(real.difference) - 1e-9;
  const rand = seededRandom(seed);
  let k = 0;
  for (let s = 0; s < shuffles; s++) {
    let sum = 0;
    for (let c = 0; c < values.length; c++) {
      const v = values[c]!;
      const n = v.length;
      const take = nA[c]!;
      let sumA = 0;
      // Partial Fisher–Yates: the first `take` places become a random group a. The array stays a
      // permutation of the cell's values, so it can be reshuffled in place next time.
      for (let i = 0; i < take; i++) {
        const j = i + Math.floor(rand() * (n - i));
        const x = v[j]!;
        v[j] = v[i]!;
        v[i] = x;
        sumA += x;
      }
      sum += weights[c]! * (sumA / take - (totals[c]! - sumA) / nB[c]!);
    }
    if (Math.abs(sum / weightSum) >= bar) k++;
  }
  return (k + 1) / (shuffles + 1);
}

/**
 * Holm's method: which comparisons are clear at `alpha` across all of them. Walking the p-values
 * from smallest, the i-th (0-based) is clear when p < alpha / (m − i); the first that isn't stops it.
 */
export function holm(ps: readonly number[], alpha = 0.05): boolean[] {
  const order = ps.map((_, i) => i).sort((x, y) => ps[x]! - ps[y]!);
  const clear = ps.map(() => false);
  for (let i = 0; i < order.length; i++) {
    if (ps[order[i]!]! >= alpha / (order.length - i)) break;
    clear[order[i]!] = true;
  }
  return clear;
}

/** Shuffles per comparison. */
export const SHUFFLES = 5000;

/** Nights each group needs, in cells that take part, before a comparison is tested. */
export const MIN_NIGHTS = 20;

export type Outcome = "clear" | "not-clear" | "too-few";

/** One habit against one sleep measure. */
export interface Comparison {
  habit: HabitId;
  measure: SleepMeasureId;
  outcome: Outcome;
  /** Matched difference, a minus b, in the measure's own units (°C for temperature); null when no cell has both groups. */
  difference: number | null;
  nightsA: number;
  nightsB: number;
}

export type SleepComparison =
  | { status: "needs-hevy" }
  /** `comparisons`: every habit against every measure, HABITS order then SLEEP_MEASURES order. `since`: the first night compared. */
  | { status: "compared"; since: string | null; comparisons: Comparison[] };

/**
 * Every habit against every Sleep measure. Needs real Hevy data that can vouch for rest days: never
 * the sample beside a real export, a readable sync time, and at least one workout. Comparisons with
 * fewer than MIN_NIGHTS nights in either group aren't tested; the rest are judged together by Holm.
 */
export function compareSleep(health: HealthDataset, training: Training, timeZone: string, shuffles = SHUFFLES): SleepComparison {
  const coverEnd = trainingBesideHealth(training.data.source, health.source) ? trainingCoverEnd(training, timeZone) : null;
  if (coverEnd === null || training.days.size === 0) return { status: "needs-hevy" };
  const nights = comparisonNights(sleepDays(health.days), training, coverEnd, health.export_date, timeZone);
  const comparisons: Comparison[] = [];
  const tested: { index: number; p: number }[] = [];
  for (const habit of HABITS) {
    const groups = habitGroups(nights, habit);
    for (const measure of SLEEP_MEASURES) {
      const cells = new Map<string, CellValues>();
      for (const { cell, group, night } of groups) {
        const value = night[measure.key];
        if (value === undefined) continue;
        let values = cells.get(cell);
        if (!values) cells.set(cell, (values = { a: [], b: [] }));
        values[group].push(value);
      }
      const matched = matchedDifference(cells);
      const nightsA = matched?.nightsA ?? 0;
      const nightsB = matched?.nightsB ?? 0;
      const index = comparisons.length;
      const enough = nightsA >= MIN_NIGHTS && nightsB >= MIN_NIGHTS;
      if (enough) tested.push({ index, p: shuffleP(cells, shuffles, index + 1) });
      comparisons.push({ habit, measure: measure.id, outcome: enough ? "not-clear" : "too-few", difference: matched?.difference ?? null, nightsA, nightsB });
    }
  }
  holm(tested.map((t) => t.p)).forEach((clear, i) => {
    if (clear) comparisons[tested[i]!.index]!.outcome = "clear";
  });
  return { status: "compared", since: nights[0]?.night.date ?? null, comparisons };
}

const cache = new WeakMap<HealthDataset, WeakMap<Training, SleepComparison>>();

/**
 * `compareSleep`, worked out once per loaded Health file and Training data: the Sleep tab
 * unmounts on every route change, and the comparison takes a noticeable moment on a real export.
 */
export function cachedCompareSleep(health: HealthDataset, training: Training, timeZone: string, shuffles = SHUFFLES): SleepComparison {
  let byTraining = cache.get(health);
  if (!byTraining) cache.set(health, (byTraining = new WeakMap()));
  let result = byTraining.get(training);
  if (!result) byTraining.set(training, (result = compareSleep(health, training, timeZone, shuffles)));
  return result;
}
