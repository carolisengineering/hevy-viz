import { describe, expect, it } from "vitest";
import type { ActivityDay } from "./health";
import { cellOf, comparisonNights, habitGroups, thirdCuts, type CompareNight } from "./sleepCompare";
import { dataset, template, workout } from "./testkit";
import { buildTraining, type Training } from "./training";
import type { HevyWorkout } from "./types";

const TZ = "UTC";
const squat = template("squat", "weight_reps", "quadriceps");

/** A workout on `date` from `start` ("HH:MM", UTC) lasting `minutes`. */
function lift(id: string, date: string, start: string, minutes = 60): HevyWorkout {
  const w = workout(id, date, [["squat", [{ weight_kg: 100, reps: 5 }]]]);
  const begin = new Date(`${date}T${start}:00Z`);
  return { ...w, start_time: begin.toISOString(), end_time: new Date(begin.getTime() + minutes * 60_000).toISOString() };
}

const train = (workouts: HevyWorkout[]): Training =>
  buildTraining(dataset(workouts, [squat]), TZ, new Date("2026-11-14T12:00:00Z"));

/** A night with stages, unless `staged` is false. */
const night = (date: string, extra: Partial<ActivityDay> = {}, staged = true): ActivityDay => ({
  date,
  sleep_min: 420,
  ...(staged && { deep_min: 60, rem_min: 90, core_min: 250, awake_min: 20 }),
  ...extra,
});

/** Every day from `from` to `to`, inclusive. */
function daysFrom(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

describe("cellOf", () => {
  it("pairs the weekday with the quarter of its year", () => {
    expect(cellOf("2025-04-07")).toBe("1|2025-Q2");
    expect(cellOf("2025-12-31")).toBe("3|2025-Q4");
  });
});

describe("thirdCuts", () => {
  it("interpolates the one-third and two-thirds points", () => {
    const cuts = thirdCuts([9, 1, 2, 3, 4, 5, 6, 7, 8])!;
    expect(cuts.low).toBeCloseTo(11 / 3, 9);
    expect(cuts.high).toBeCloseTo(19 / 3, 9);
  });

  it("gives none for fewer than three values", () => {
    expect(thirdCuts([5, 5])).toBeNull();
  });

  it("gives none when every value is the same", () => {
    expect(thirdCuts([4, 4, 4, 4])).toBeNull();
  });
});

describe("comparisonNights", () => {
  const training = train([lift("a", "2025-03-03", "09:00"), lift("b", "2025-03-05", "09:00")]);
  const all = (days: ActivityDay[], coverEnd = "2025-03-20", exportDate = "2025-03-20") =>
    comparisonNights(days, training, coverEnd, exportDate, TZ).map((n) => n.day);

  it("keeps a night with enough sleep after a covered day", () => {
    expect(all([night("2025-03-04"), night("2025-03-05")])).toEqual(["2025-03-03", "2025-03-04"]);
  });

  it("drops a night under three hours asleep", () => {
    expect(all([night("2025-03-04", { sleep_min: 170 })])).toEqual([]);
  });

  it("drops days before the first workout", () => {
    expect(all([night("2025-03-02"), night("2025-03-03"), night("2025-03-04")])).toEqual(["2025-03-03"]);
  });

  it("drops days after the cover end", () => {
    expect(all([night("2025-03-04"), night("2025-03-06")], "2025-03-04")).toEqual(["2025-03-03"]);
  });

  it("drops the night on the export date", () => {
    expect(all([night("2025-03-04"), night("2025-03-05")], "2025-03-20", "2025-03-05")).toEqual(["2025-03-03"]);
  });

  it("starts at the first night with stages, then keeps nights without them", () => {
    expect(all([night("2025-03-04", {}, false), night("2025-03-05"), night("2025-03-06", {}, false)])).toEqual(["2025-03-04", "2025-03-05"]);
  });

  it("keeps the night's own row and day D's steps", () => {
    const [n] = comparisonNights([{ date: "2025-03-03", steps: 9000 }, night("2025-03-04")], training, "2025-03-20", "2025-03-20", TZ);
    expect(n).toMatchObject({ day: "2025-03-03", lifted: true, steps: 9000, liftMinutes: 60, latestStart: 540 });
    expect(n!.night.date).toBe("2025-03-04");
  });
});

describe("habitGroups", () => {
  const nightsFor = (workouts: HevyWorkout[], from: string, to: string, steps?: (day: string, i: number) => number): CompareNight[] => {
    const training = train(workouts);
    const days = daysFrom(from, to).flatMap((d, i) => [{ date: d, ...(steps && { steps: steps(d, i) }) } as ActivityDay]);
    const rows = new Map(days.map((d) => [d.date, d]));
    for (const d of daysFrom(from, to)) rows.set(d, { ...rows.get(d)!, ...night(d) });
    return comparisonNights([...rows.values()], training, to, "2026-01-01", TZ);
  };

  it("counts the latest start on a two-workout day, and 20:00 is late", () => {
    const nights = nightsFor([lift("a", "2025-03-03", "09:00"), lift("b", "2025-03-03", "20:00"), lift("c", "2025-03-04", "19:59")], "2025-03-03", "2025-03-06");
    expect(nights.find((n) => n.day === "2025-03-03")!.latestStart).toBe(1200);
    const groups = habitGroups(nights, "late").map((g) => [g.night.date, g.group]);
    expect(groups).toEqual([
      ["2025-03-04", "a"],
      ["2025-03-05", "b"],
    ]);
  });

  it("splits long and short lifting days by thirds of their length", () => {
    const workouts = daysFrom("2025-03-03", "2025-03-11").map((d, i) => lift(`w${i}`, d, "09:00", 10 * (i + 1)));
    const groups = habitGroups(nightsFor(workouts, "2025-03-03", "2025-03-12"), "long");
    const by = (g: "a" | "b") => groups.filter((x) => x.group === g).map((x) => x.night.date);
    expect(by("b")).toEqual(["2025-03-04", "2025-03-05", "2025-03-06"]);
    expect(by("a")).toEqual(["2025-03-10", "2025-03-11", "2025-03-12"]);
  });

  it("leaves out a lifting day without a usable length", () => {
    const broken = { ...lift("x", "2025-03-03", "09:00"), end_time: "garbage" };
    const workouts = [broken, ...daysFrom("2025-03-04", "2025-03-12").map((d, i) => lift(`w${i}`, d, "09:00", 10 * (i + 1)))];
    const nights = nightsFor(workouts, "2025-03-03", "2025-03-13");
    expect(nights.find((n) => n.day === "2025-03-03")!.liftMinutes).toBeUndefined();
    expect(habitGroups(nights, "long").some((g) => g.night.date === "2025-03-04")).toBe(false);
  });

  it("matches steps on lifting or rest", () => {
    // Mon 2025-03-03 and Mon 2025-03-10: one lifted, one not, both in 2025-Q1.
    const nights = nightsFor([lift("a", "2025-03-03", "09:00")], "2025-03-03", "2025-03-12", (_d, i) => 1000 * (i + 1));
    const groups = habitGroups(nights, "steps");
    const cellOfNight = (date: string) => groups.find((g) => g.night.date === date)?.cell;
    expect(cellOfNight("2025-03-04")).toBe("1|2025-Q1|lift");
    expect(cellOfNight("2025-03-11")).toBe("1|2025-Q1|rest");
  });

  it("makes no long groups from two lifting days", () => {
    const nights = nightsFor([lift("a", "2025-03-03", "09:00", 30), lift("b", "2025-03-04", "09:00", 90)], "2025-03-03", "2025-03-06");
    expect(habitGroups(nights, "long")).toEqual([]);
  });

  it("puts lifting days in a and rest days in b", () => {
    const nights = nightsFor([lift("a", "2025-03-03", "09:00")], "2025-03-03", "2025-03-05");
    expect(habitGroups(nights, "lifting").map((g) => [g.night.date, g.group])).toEqual([
      ["2025-03-04", "a"],
      ["2025-03-05", "b"],
    ]);
  });
});
