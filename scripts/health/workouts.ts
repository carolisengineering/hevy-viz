// Reads <Workout> elements from export.xml, line by line. A workout's start tag
// is on one line; its children (statistics, events, routes) follow until
// </Workout>, unless the start tag closes itself.
import type { HealthWorkout } from "../../src/core/types.ts";
import { ON_FOOT, toKilocalories, wallMs, type DeviceKind, type StepRecords } from "./aggregate.ts";
import { DATE_TIME, attributes } from "./xml.ts";

const KM_PER = { km: 1, mi: 1.609344, m: 0.001, yd: 0.0009144 } as const;
const MINUTES_PER = { min: 1, s: 1 / 60, hr: 60 } as const;
const ENERGY_UNITS = new Set(["Cal", "kcal", "kJ"]);
const DISTANCE_STATS = new Set(["DistanceWalkingRunning", "DistanceCycling", "DistanceSwimming"]);
const STAT_PREFIX = "HKQuantityTypeIdentifier";
const WATCH_SOURCE = /Apple\s+Watch\s*$/;

/** A distance in km, or undefined for a unit other than km, mi, m or yd. */
export function workoutKilometers(value: number, unit: string): number | undefined {
  const factor = (KM_PER as Record<string, number>)[unit];
  return factor === undefined ? undefined : value * factor;
}

/** "2025-03-04 09:00:00 -0600" → "2025-03-04T15:00:00.000Z". */
export function toInstant(healthDate: string): string {
  const offset = `${healthDate.slice(20, 23)}:${healthDate.slice(23, 25)}`;
  return new Date(`${healthDate.slice(0, 10)}T${healthDate.slice(11, 19)}${offset}`).toISOString();
}

const readDate = (value: string | undefined): string => {
  if (value === undefined || !DATE_TIME.test(value)) throw new Error("Unreadable Workout record: a date is not in the form YYYY-MM-DD HH:MM:SS ±HHMM");
  return value;
};

const number = (value: string | undefined): number | undefined => {
  const n = value === undefined || value.trim() === "" ? NaN : Number(value);
  return Number.isFinite(n) ? n : undefined;
};

const kilocalories = (value: string | undefined, unit: string | undefined): number | undefined => {
  const n = number(value);
  return n === undefined || unit === undefined || !ENERGY_UNITS.has(unit) ? undefined : toKilocalories(n, unit);
};

const kilometers = (value: string | undefined, unit: string | undefined): number | undefined => {
  const n = number(value);
  return n === undefined || unit === undefined ? undefined : workoutKilometers(n, unit);
};

interface Open {
  tag: Record<string, string>;
  /** Figures from the workout's own statistics: a value, or null when a statistic was there but unreadable. */
  kcal?: number | null;
  km?: number | null;
  /** How many <WorkoutActivity> elements we're inside; their statistics are parts of the workout's own. */
  activityDepth: number;
}

/** Collects <Workout> elements line by line. */
export class WorkoutReader {
  private current: Open | null = null;
  /** Each finished workout with its wall-time start and end, for the step estimate. */
  private readonly done: { workout: HealthWorkout; source: string; wallStart: string; wallEnd: string }[] = [];

  /** Feed every line; returns true if the line belonged to a workout. */
  line(line: string): boolean {
    const text = line.trim();
    const open = this.current;
    if (open === null) {
      if (!text.startsWith("<Workout ")) return false;
      const tag = attributes(text);
      readDate(tag.startDate);
      readDate(tag.endDate);
      this.current = { tag, activityDepth: 0 };
      if (text.endsWith("/>")) this.finish();
      return true;
    }
    if (text.startsWith("</Workout>")) this.finish();
    else if (text.startsWith("<WorkoutActivity ") && !text.endsWith("/>")) open.activityDepth++;
    else if (text.startsWith("</WorkoutActivity>")) open.activityDepth--;
    else if (text.startsWith("<WorkoutStatistics ") && open.activityDepth === 0) this.statistic(open, attributes(text));
    return true;
  }

  /**
   * Finished non-Hevy workouts, sorted by start. With `steps`, walks, runs and hikes get an estimate, rounded to 100, when records cover them.
   * `devices` (source name → kind) names a workout from the person's own device by its kind, so the device's name, which holds theirs, is never kept.
   */
  workouts(steps?: StepRecords, devices?: ReadonlyMap<string, DeviceKind>): HealthWorkout[] {
    const out = this.done.map(({ workout: read, source, wallStart, wallEnd }) => {
      const device = devices?.get(source);
      const workout = device ? { ...read, app: device } : read;
      if (!steps || !ON_FOOT.has(workout.type)) return workout;
      const estimate = steps.stepsIn(wallMs(wallStart), wallMs(wallEnd));
      return estimate === null ? workout : { ...workout, steps: Math.round(estimate / 100) * 100 };
    });
    return out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  }

  private statistic(open: Open, a: Record<string, string>): void {
    const type = (a.type ?? "").replace(STAT_PREFIX, "");
    if (type === "ActiveEnergyBurned" && open.kcal === undefined) open.kcal = kilocalories(a.sum, a.unit) ?? null;
    else if (DISTANCE_STATS.has(type) && open.km === undefined) open.km = kilometers(a.sum, a.unit) ?? null;
  }

  private finish(): void {
    const { tag, kcal: statKcal, km: statKm } = this.current!;
    this.current = null;
    const source = tag.sourceName ?? "";
    if (source === "Hevy") return;

    const start = toInstant(tag.startDate!);
    const end = toInstant(tag.endDate!);
    const perMinute = (MINUTES_PER as Record<string, number>)[tag.durationUnit ?? ""];
    const duration = number(tag.duration);
    const rawMinutes = duration !== undefined && perMinute !== undefined ? duration * perMinute : (Date.parse(end) - Date.parse(start)) / 60_000;
    const kcal = statKcal !== undefined ? statKcal : kilocalories(tag.totalEnergyBurned, tag.totalEnergyBurnedUnit);
    const km = statKm !== undefined ? statKm : kilometers(tag.totalDistance, tag.totalDistanceUnit);

    const workout: HealthWorkout = {
      type: (tag.workoutActivityType ?? "").replace("HKWorkoutActivityType", ""),
      // The Watch's own workouts are named after the device ("<name>'s Apple Watch"); apps that record on the Watch keep their name.
      // Device names may use a non-breaking space ("Apple\u00a0Watch"); \s matches any space. workouts() also maps every
      // source known from step records to be a device, which covers renamed and other-language device names.
      app: WATCH_SOURCE.test(source) ? "Apple Watch" : source,
      start,
      end,
      minutes: Math.round(rawMinutes * 10) / 10,
    };
    if (kcal != null) workout.kcal = Math.round(kcal);
    if (km != null) workout.distance_km = Math.round(km * 100) / 100;
    this.done.push({ workout, source, wallStart: tag.startDate!.slice(0, 19), wallEnd: tag.endDate!.slice(0, 19) });
  }
}
