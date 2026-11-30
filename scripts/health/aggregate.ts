import type { HealthDay } from "../../src/core/types.ts";

/** The kind of the person's own device a record came from; its name is never kept. */
export type DeviceKind = "Apple Watch" | "iPhone";

/** A sleep record's value. Asleep means core, deep, REM or unspecified; "other" is in bed. */
export type SleepStage = "core" | "deep" | "rem" | "unspecified" | "awake" | "other";

/** One parsed record or summary; times are wall time "YYYY-MM-DD HH:MM:SS" (offset dropped). */
export type HealthRecord =
  | { kind: "quantity"; type: "steps" | "distance"; source: string; watch: boolean; device?: DeviceKind; start: string; end: string; value: number; unit: string }
  | { kind: "sleep"; source: string; start: string; end: string; stage: SleepStage }
  | { kind: "respiratory"; start: string; value: number } // breaths per minute
  | { kind: "wristTemp"; end: string; celsius: number }
  | { kind: "summary"; date: string; activeEnergy: number; activeEnergyUnit: string; exerciseMin: number }
  | { kind: "weight"; source: string; start: string; value: number; unit: "lb" | "kg" }
  | { kind: "restingHr"; start: string; value: number };

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const KM_PER_MILE = 1.609344;
const KJ_PER_KCAL = 4.184;
const KG_PER_LB = 0.45359237;

export type Interval = readonly [startMs: number, endMs: number];

/** Wall time as epoch ms, read as if it were UTC. Only differences and calendar fields are used, so DST never enters. */
export function wallMs(wall: string): number {
  return Date.parse(`${wall.replace(" ", "T")}Z`);
}

const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const hourKey = (ms: number) => new Date(ms).toISOString().slice(0, 13).replace("T", " ");

/** Share of `value` that falls in each wall-clock hour ("YYYY-MM-DD HH"), in proportion to time. A zero-length record, or one whose wall clock runs backwards across a clock change, goes wholly to its start hour. */
export function splitByHour(startMs: number, endMs: number, value: number): Map<string, number> {
  const shares = new Map<string, number>();
  if (endMs <= startMs) {
    shares.set(hourKey(startMs), value);
    return shares;
  }
  const total = endMs - startMs;
  for (let hourStart = Math.floor(startMs / HOUR_MS) * HOUR_MS; hourStart < endMs; hourStart += HOUR_MS) {
    const overlap = Math.min(endMs, hourStart + HOUR_MS) - Math.max(startMs, hourStart);
    shares.set(hourKey(hourStart), (value * overlap) / total);
  }
  return shares;
}

/** For each hour, the largest total across sources (not the sum). */
export function hourlyMax(bySource: Iterable<Map<string, number>>): Map<string, number> {
  const best = new Map<string, number>();
  for (const hours of bySource) {
    for (const [hour, value] of hours) best.set(hour, Math.max(best.get(hour) ?? 0, value));
  }
  return best;
}

/** Sum hourly totals into local days ("YYYY-MM-DD"). */
export function sumByDay(hours: Map<string, number>): Map<string, number> {
  const days = new Map<string, number>();
  for (const [hour, value] of hours) {
    const day = hour.slice(0, 10);
    days.set(day, (days.get(day) ?? 0) + value);
  }
  return days;
}

/** Merge overlapping or touching intervals into a sorted, disjoint list. */
export function unionIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** The day a sleep interval belongs to: D when it ends in (D-1 18:00, D 18:00]. A night files under the morning, a nap under its own day. */
export function nightDay(endMs: number): string {
  return isoDate(endMs + 6 * HOUR_MS - 1);
}

export function toKilometers(value: number, unit: string): number {
  return unit === "mi" ? value * KM_PER_MILE : value;
}

export function toKilocalories(value: number, unit: string): number {
  return unit === "kJ" ? value / KJ_PER_KCAL : value;
}

export function toKilograms(value: number, unit: "lb" | "kg"): number {
  return unit === "lb" ? value * KG_PER_LB : value;
}

/** Weight sources by exact sourceName, most trusted first: the scale measures; the others may copy it or be typed in. Any other source ranks after these. */
export const WEIGHT_SOURCE_ORDER: readonly string[] = ["VeSync", "MacroFactor", "Lose It!", "Hevy"];

const weightRank = (source: string) => {
  const i = WEIGHT_SOURCE_ORDER.indexOf(source);
  return i === -1 ? WEIGHT_SOURCE_ORDER.length : i;
};

/** A day's one weight: the most trusted source's earliest reading. Never an average of copies. */
export function pickWeight(readings: readonly { source: string; start: string; kg: number }[]): number {
  let best = readings[0]!;
  for (const r of readings) {
    const byRank = weightRank(r.source) - weightRank(best.source);
    if (byRank < 0 || (byRank === 0 && r.start < best.start)) best = r;
  }
  return best.kg;
}

/** One source's time in each stage on one day, in ms. */
export interface StageTotals {
  core: number;
  deep: number;
  rem: number;
  awake: number;
}

type Stage = keyof StageTotals;
const STAGES: readonly Stage[] = ["core", "deep", "rem", "awake"];
const asleepTotal = (t: StageTotals) => t.core + t.deep + t.rem;

/** A night's stages come from one source, never a sum: the one with the most staged time. Sources with no core, deep or REM (an app writing only Awake) don't count. Null when none qualifies. */
export function pickStages(bySource: ReadonlyMap<string, StageTotals>): StageTotals | null {
  let best: { source: string; totals: StageTotals } | null = null;
  for (const [source, totals] of bySource) {
    if (asleepTotal(totals) <= 0) continue;
    const size = asleepTotal(totals) + totals.awake;
    const bestSize = best ? asleepTotal(best.totals) + best.totals.awake : -1;
    if (!best || size > bestSize || (size === bestSize && source < best.source)) best = { source, totals };
  }
  return best?.totals ?? null;
}

/** Mean of the readings that fall inside sleep (edges included), by the day each sleep interval files under. `asleep` is sorted and disjoint, as `unionIntervals` returns. */
export function inSleepAverages(asleep: readonly Interval[], readings: readonly { ms: number; value: number }[]): Map<string, number> {
  const sums = new Map<string, { total: number; count: number }>();
  for (const { ms, value } of readings) {
    // Last interval starting at or before the reading.
    let lo = 0;
    let hi = asleep.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (asleep[mid]![0] <= ms) lo = mid + 1;
      else hi = mid;
    }
    const interval = asleep[lo - 1];
    if (!interval || ms > interval[1]) continue;
    const day = nightDay(interval[1]);
    const sum = sums.get(day) ?? { total: 0, count: 0 };
    sum.total += value;
    sum.count += 1;
    sums.set(day, sum);
  }
  return new Map([...sums].map(([day, { total, count }]) => [day, total / count]));
}

type QuantityType = "steps" | "distance";

/** Workout types whose steps are estimated. Steps during yoga or a swim mean little. */
export const ON_FOOT: ReadonlySet<string> = new Set(["Walking", "Running", "Hiking"]);

interface SourceSteps {
  starts: number[];
  ends: number[];
  values: number[];
  /** Indexes in start order; rebuilt after an add. */
  order: Int32Array | null;
  longest: number;
}

/** Every step record, per source, as wall-ms intervals, for estimating a workout's steps. */
export class StepRecords {
  private readonly sources = new Map<string, SourceSteps>();

  add(source: string, startMs: number, endMs: number, value: number): void {
    let s = this.sources.get(source);
    if (!s) this.sources.set(source, (s = { starts: [], ends: [], values: [], order: null, longest: 0 }));
    s.starts.push(startMs);
    s.ends.push(endMs);
    s.values.push(value);
    s.order = null;
    s.longest = Math.max(s.longest, endMs - startMs);
  }

  /** Largest per-source total of steps inside [startMs, endMs), each record counted in proportion to its overlap; null when no record overlaps. */
  stepsIn(startMs: number, endMs: number): number | null {
    let best: number | null = null;
    for (const s of this.sources.values()) {
      const order = s.order ?? (s.order = Int32Array.from(s.starts.keys()).sort((a, b) => s.starts[a]! - s.starts[b]!));
      // First record that could reach into the window: none longer than `longest` starts earlier.
      let lo = 0;
      let hi = order.length;
      const from = startMs - s.longest;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (s.starts[order[mid]!]! < from) lo = mid + 1;
        else hi = mid;
      }
      let total = 0;
      let overlapped = false;
      for (let k = lo; k < order.length; k++) {
        const i = order[k]!;
        const rs = s.starts[i]!;
        if (rs >= endMs) break;
        const re = s.ends[i]!;
        if (re <= rs) {
          if (rs >= startMs) {
            total += s.values[i]!;
            overlapped = true;
          }
          continue;
        }
        const overlap = Math.min(re, endMs) - Math.max(rs, startMs);
        if (overlap <= 0) continue;
        total += (s.values[i]! * overlap) / (re - rs);
        overlapped = true;
      }
      if (overlapped && (best === null || total > best)) best = total;
    }
    return best;
  }
}

export class HealthAggregator {
  private readonly quantities: Record<QuantityType, Map<string, Map<string, number>>> = { steps: new Map(), distance: new Map() };
  private readonly watchDays = new Set<string>();
  private readonly summaries = new Map<string, { kcal: number; exerciseMin: number }>();
  private readonly asleep: Interval[] = [];
  /** Source → stage → intervals. */
  private readonly stages = new Map<string, Record<Stage, Interval[]>>();
  private readonly breaths: { ms: number; value: number }[] = [];
  private readonly wristTemps = new Map<string, number[]>();
  private readonly weights = new Map<string, { source: string; start: string; kg: number }[]>();
  private readonly restingHrs = new Map<string, number[]>();
  /** Step records kept whole, for workout step estimates. */
  readonly steps = new StepRecords();
  /** Source name → device kind, from step records, which only the person's devices write with a device. Device names hold the person's name. */
  readonly devices = new Map<string, DeviceKind>();

  add(record: HealthRecord): void {
    if (record.kind === "quantity") {
      const startMs = wallMs(record.start);
      // A wall end before the start is a real record across a clock change (offsets are dropped), so it counts like a zero-length one.
      const endMs = wallMs(record.end);
      const value = record.type === "distance" ? toKilometers(record.value, record.unit) : record.value;
      const bySource = this.quantities[record.type];
      let hours = bySource.get(record.source);
      if (!hours) bySource.set(record.source, (hours = new Map()));
      for (const [hour, share] of splitByHour(startMs, endMs, value)) hours.set(hour, (hours.get(hour) ?? 0) + share);
      if (record.type === "steps") this.steps.add(record.source, startMs, endMs, value);
      if (record.type === "steps" && record.device) this.devices.set(record.source, record.device);
      if (record.watch) this.watchDays.add(isoDate(startMs));
    } else if (record.kind === "sleep") {
      const start = wallMs(record.start);
      const end = wallMs(record.end);
      if (end <= start || record.stage === "other") return; // an empty or backwards interval is bad data
      if (record.stage !== "awake") this.asleep.push([start, end]);
      if (record.stage !== "unspecified") {
        let bySource = this.stages.get(record.source);
        if (!bySource) this.stages.set(record.source, (bySource = { core: [], deep: [], rem: [], awake: [] }));
        bySource[record.stage].push([start, end]);
      }
    } else if (record.kind === "respiratory") {
      this.breaths.push({ ms: wallMs(record.start), value: record.value });
    } else if (record.kind === "wristTemp") {
      const day = nightDay(wallMs(record.end));
      let values = this.wristTemps.get(day);
      if (!values) this.wristTemps.set(day, (values = []));
      values.push(record.celsius);
    } else if (record.kind === "weight") {
      const day = record.start.slice(0, 10);
      let readings = this.weights.get(day);
      if (!readings) this.weights.set(day, (readings = []));
      readings.push({ source: record.source, start: record.start, kg: toKilograms(record.value, record.unit) });
    } else if (record.kind === "restingHr") {
      const day = record.start.slice(0, 10);
      let values = this.restingHrs.get(day);
      if (!values) this.restingHrs.set(day, (values = []));
      values.push(record.value);
    } else {
      this.summaries.set(record.date, { kcal: toKilocalories(record.activeEnergy, record.activeEnergyUnit), exerciseMin: record.exerciseMin });
    }
  }

  /** Rows for every day with at least one measure, ascending. */
  days(): HealthDay[] {
    const rows = new Map<string, HealthDay>();
    const row = (date: string) => {
      let r = rows.get(date);
      if (!r) rows.set(date, (r = { date }));
      return r;
    };

    for (const [day, total] of sumByDay(hourlyMax(this.quantities.steps.values()))) row(day).steps = Math.round(total);
    for (const [day, total] of sumByDay(hourlyMax(this.quantities.distance.values()))) row(day).distance_km = Math.round(total * 100) / 100;

    for (const day of this.watchDays) {
      const ring = this.summaries.get(day);
      if (!ring) continue;
      const r = row(day);
      r.active_kcal = Math.round(ring.kcal);
      r.exercise_min = Math.round(ring.exerciseMin);
    }

    const asleep = unionIntervals(this.asleep);
    const sleepMs = new Map<string, number>();
    for (const [start, end] of asleep) {
      const day = nightDay(end);
      sleepMs.set(day, (sleepMs.get(day) ?? 0) + (end - start));
    }
    for (const [day, ms] of sleepMs) row(day).sleep_min = Math.round(ms / MINUTE_MS);

    const stagesByDay = new Map<string, Map<string, StageTotals>>();
    for (const [source, byStage] of this.stages) {
      for (const stage of STAGES) {
        for (const [start, end] of unionIntervals(byStage[stage])) {
          const day = nightDay(end);
          let bySource = stagesByDay.get(day);
          if (!bySource) stagesByDay.set(day, (bySource = new Map()));
          let totals = bySource.get(source);
          if (!totals) bySource.set(source, (totals = { core: 0, deep: 0, rem: 0, awake: 0 }));
          totals[stage] += end - start;
        }
      }
    }
    for (const [day, bySource] of stagesByDay) {
      const picked = pickStages(bySource);
      if (!picked) continue;
      const r = row(day);
      r.core_min = Math.round(picked.core / MINUTE_MS);
      r.deep_min = Math.round(picked.deep / MINUTE_MS);
      r.rem_min = Math.round(picked.rem / MINUTE_MS);
      r.awake_min = Math.round(picked.awake / MINUTE_MS);
    }

    for (const [day, mean] of inSleepAverages(asleep, this.breaths)) row(day).resp_rate = Math.round(mean * 10) / 10;
    for (const [day, values] of this.wristTemps) row(day).wrist_temp_c = Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100;

    for (const [day, readings] of this.weights) row(day).weight_kg = Math.round(pickWeight(readings) * 100) / 100;
    for (const [day, values] of this.restingHrs) row(day).resting_hr = Math.round(values.reduce((a, b) => a + b, 0) / values.length);

    return [...rows.values()].sort((a, b) => a.date.localeCompare(b.date));
  }
}
