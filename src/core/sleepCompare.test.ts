import { describe, expect, it } from "vitest";
import { addDays } from "./dates";
import type { ActivityDay } from "./health";
import { cachedCompareSleep, cellOf, compareSleep, comparisonNights, habitGroups, holm, matchedDifference, seededRandom, shuffleP, thirdCuts, type CellValues, type CompareNight } from "./sleepCompare";
import { dataset, template, workout } from "./testkit";
import { buildTraining, type Training } from "./training";
import type { HealthDataset, HealthDay, HevyWorkout } from "./types";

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

/** Normal noise from a seeded generator (Box–Muller). */
function normal(rand: () => number): () => number {
  return () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
}

/** `count` cells, each with `perGroup` values in a and in b; a is shifted by `shift`. */
function noiseCells(rand: () => number, count: number, perGroup: number, shift = 0): Map<string, CellValues> {
  const z = normal(rand);
  const cells = new Map<string, CellValues>();
  for (let c = 0; c < count; c++) {
    cells.set(`c${c}`, { a: Array.from({ length: perGroup }, () => z() + shift), b: Array.from({ length: perGroup }, () => z()) });
  }
  return cells;
}

describe("matchedDifference", () => {
  it("weights each cell's gap by n_a·n_b/(n_a+n_b)", () => {
    const m = matchedDifference(
      new Map([
        ["x", { a: [10, 10], b: [0, 0] }],
        ["y", { a: [1], b: [1, 1, 1] }],
      ]),
    )!;
    // x: weight 1, gap 10; y: weight 0.75, gap 0.
    expect(m.difference).toBeCloseTo(10 / 1.75, 9);
    expect(m.nightsA).toBe(3);
    expect(m.nightsB).toBe(5);
  });

  it("leaves a one-sided cell out of the counts", () => {
    const m = matchedDifference(
      new Map([
        ["x", { a: [2], b: [1] }],
        ["y", { a: [], b: [5, 5, 5] }],
      ]),
    )!;
    expect(m).toEqual({ difference: 1, nightsA: 1, nightsB: 1 });
  });

  it("gives none when no cell has both groups", () => {
    expect(matchedDifference(new Map([["x", { a: [1], b: [] }]]))).toBeNull();
  });
});

describe("seededRandom", () => {
  it("repeats for the same seed and stays in [0, 1)", () => {
    const take = () => {
      const r = seededRandom(1);
      return Array.from({ length: 5 }, r);
    };
    const first = take();
    expect(take()).toEqual(first);
    for (const v of first) expect(v >= 0 && v < 1).toBe(true);
  });
});

describe("shuffleP", () => {
  it("finds a shift of one standard deviation", () => {
    const cells = noiseCells(seededRandom(3), 2, 20, 1);
    expect(shuffleP(cells, 2000, 1)).toBeLessThan(0.001);
  });

  it("finds nothing when both groups hold the same values", () => {
    const cells = new Map([["x", { a: [1, 2, 3, 4, 5], b: [1, 2, 3, 4, 5] }]]);
    expect(shuffleP(cells, 2000, 1)).toBeGreaterThan(0.5);
  });

  it("gives the same p for the same inputs and seed", () => {
    const cells = noiseCells(seededRandom(5), 3, 8, 0.3);
    expect(shuffleP(cells, 500, 9)).toBe(shuffleP(cells, 500, 9));
  });

  it("ignores a one-sided cell", () => {
    const cells = new Map([
      ["x", { a: [1, 2, 3, 4, 5, 6], b: [1, 2, 3, 4, 5, 6] }],
      ["y", { a: [100, 100, 100], b: [] }],
    ]);
    expect(Number.isNaN(shuffleP(cells, 500, 1))).toBe(false);
    expect(shuffleP(cells, 500, 1)).toBeGreaterThan(0.5);
  });
});

describe("holm", () => {
  it("stops at the first p-value over its bar", () => {
    expect(holm([0.01, 0.04, 0.03], 0.05)).toEqual([true, false, false]);
  });

  it("passes every p-value under its bar", () => {
    expect(holm([0.001, 0.02, 0.04])).toEqual([true, true, true]);
  });

  it("handles no comparisons", () => {
    expect(holm([])).toEqual([]);
  });
});

describe("false findings", () => {
  it("rarely shows a finding on data with no effect", () => {
    // The method's nominal rate is 5% of datasets. The slack to 10% keeps a correct build from
    // failing on an unlucky seed; a failure here is never fixed by changing the seed.
    const rand = seededRandom(42);
    let withFinding = 0;
    for (let d = 0; d < 200; d++) {
      const ps = Array.from({ length: 8 }, (_, i) => shuffleP(noiseCells(rand, 4, 10), 1000, i + 1));
      if (holm(ps).some(Boolean)) withFinding++;
    }
    expect(withFinding).toBeLessThanOrEqual(20);
  });
});

describe("compareSleep", () => {
  const NOW = new Date("2026-11-14T12:00:00Z");
  const FIRST = "2025-01-06"; // a Monday
  const WEEKS = 60;

  /** 60 weeks of days; `lifts(day, rand)` decides lifting, `fill(day, liftedBefore, z)` the Health row. */
  function build(lifts: (day: string, rand: () => number) => boolean, fill: (day: string, liftedBefore: boolean, z: () => number) => HealthDay) {
    const rand = seededRandom(7);
    const z = normal(rand);
    const workouts: HevyWorkout[] = [];
    const days: HealthDay[] = [];
    const lifted = new Set<string>();
    for (let i = 0; i < WEEKS * 7; i++) {
      const day = addDays(FIRST, i);
      if (lifts(day, rand)) {
        lifted.add(day);
        workouts.push(lift(`w${i}`, day, "09:00"));
      }
      days.push(fill(day, lifted.has(addDays(day, -1)), z));
    }
    const health: HealthDataset = { source: "apple-health", imported_at: "2026-11-14T12:00:00Z", export_date: "2026-11-14", days };
    return { health, training: buildTraining(dataset(workouts, [squat]), TZ, NOW), lifted };
  }

  const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

  /** Lifting Mon/Tue/Thu/Fri, every fifth such day skipped; deep sleep +20 min after lifting. */
  function planted() {
    let count = 0;
    return build(
      (day) => [1, 2, 4, 5].includes(weekday(day)) && ++count % 5 !== 0,
      (day, liftedBefore, z) => ({
        date: day,
        steps: Math.round(9000 + 2000 * z()),
        sleep_min: Math.round(430 + 20 * z()),
        deep_min: Math.round(60 + 8 * z() + (liftedBefore ? 20 : 0)),
        rem_min: Math.round(90 + 10 * z()),
        core_min: Math.round(250 + 15 * z()),
        awake_min: Math.round(20 + 5 * z()),
        resting_hr: Math.round(58 + 2 * z()),
        resp_rate: Math.round((14.5 + 0.5 * z()) * 10) / 10,
        wrist_temp_c: Math.round((35.3 + 0.2 * z()) * 100) / 100,
      }),
    );
  }

  it("finds a planted difference in deep sleep after lifting", () => {
    const { health, training } = planted();
    const result = compareSleep(health, training, TZ, 1000);
    if (result.status !== "compared") throw new Error(result.status);
    expect(result.comparisons).toHaveLength(32);
    const deep = result.comparisons.find((c) => c.habit === "lifting" && c.measure === "deep")!;
    expect(deep.outcome).toBe("clear");
    expect(Math.abs(deep.difference! - 20)).toBeLessThan(3);
    expect(deep.nightsB).toBeGreaterThanOrEqual(20);
  });

  it("has too few nights for late workouts when none start at 8 pm", () => {
    const { health, training } = planted();
    const result = compareSleep(health, training, TZ, 1000);
    if (result.status !== "compared") throw new Error(result.status);
    const late = result.comparisons.filter((c) => c.habit === "late");
    expect(late).toHaveLength(8);
    for (const c of late) expect(c.outcome).toBe("too-few");
  });

  it("names the first night compared", () => {
    const { health, training } = planted();
    const result = compareSleep(health, training, TZ, 1000);
    expect(result).toMatchObject({ status: "compared", since: addDays(FIRST, 1) });
  });

  it("doesn't mistake a weekend effect for lifting", () => {
    const { health, training, lifted } = build(
      (day, rand) => rand() < (weekday(day) === 6 ? 0.3 : 0.8),
      (day, _liftedBefore, z) => ({ date: day, sleep_min: Math.round(420 + 20 * z() + (weekday(addDays(day, -1)) === 6 ? 120 : 0)) }),
    );
    // The trap is real: a plain average blames lifting for the long nights after Saturdays.
    const nights = health.days.filter((d) => d.date > FIRST && d.date < health.export_date);
    const avg = (xs: HealthDay[]) => xs.reduce((s, d) => s + d.sleep_min!, 0) / xs.length;
    const plain = avg(nights.filter((d) => lifted.has(addDays(d.date, -1)))) - avg(nights.filter((d) => !lifted.has(addDays(d.date, -1))));
    expect(plain).toBeLessThan(-30);
    const result = compareSleep(health, training, TZ, 1000);
    if (result.status !== "compared") throw new Error(result.status);
    const asleep = result.comparisons.find((c) => c.habit === "lifting" && c.measure === "asleep")!;
    expect(asleep.outcome).not.toBe("clear");
    expect(Math.abs(asleep.difference!)).toBeLessThan(10);
  });

  it("gives the same result twice", () => {
    const { health, training } = planted();
    expect(compareSleep(health, training, TZ, 1000)).toEqual(compareSleep(health, training, TZ, 1000));
  });

  it("works a comparison out once per load, however often the tab opens", () => {
    const { health, training } = planted();
    const first = cachedCompareSleep(health, training, TZ, 200);
    expect(cachedCompareSleep(health, training, TZ, 200)).toBe(first);
    const other = buildTraining(training.data, TZ, NOW);
    expect(cachedCompareSleep(health, other, TZ, 200)).not.toBe(first);
  });

  it("asks for Hevy data beside a real export when Hevy is the sample", () => {
    const { health } = planted();
    const sample = buildTraining(dataset([lift("a", "2025-03-03", "09:00")], [squat], "sample"), TZ, NOW);
    expect(compareSleep(health, sample, TZ, 1000)).toEqual({ status: "needs-hevy" });
  });

  it("asks for Hevy data when the sync time can't be read", () => {
    const { health } = planted();
    const unreadable = buildTraining({ ...dataset([lift("a", "2025-03-03", "09:00")], [squat]), synced_at: "garbage" }, TZ, NOW);
    expect(compareSleep(health, unreadable, TZ, 1000)).toEqual({ status: "needs-hevy" });
  });

  it("asks for Hevy data when there are no workouts", () => {
    const { health } = planted();
    expect(compareSleep(health, buildTraining(dataset([], [squat]), TZ, NOW), TZ, 1000)).toEqual({ status: "needs-hevy" });
  });
});
