// How exercise lines up with sleep: the nights after four exercise habits, compared with
// matched nights (same weekday, same three months of the same year). Pure: no DOM, no fetch.
import { addDays, localMinuteOfDay, parseDay, toLocalDay } from "./dates";
import type { ActivityDay } from "./health";
import type { Training } from "./training";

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
