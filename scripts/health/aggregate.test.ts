import { describe, expect, it } from "vitest";
import type { HealthDay } from "../../src/core/types.ts";
import {
  HealthAggregator,
  ON_FOOT,
  pickStages,
  pickWeight,
  StepRecords,
  toKilograms,
  wallMs,
  WEIGHT_SOURCE_ORDER,
  type DeviceKind,
  type HealthRecord,
  type SleepStage,
  type StageTotals,
} from "./aggregate.ts";

const D = "2025-03-04";
const steps = (source: string, start: string, end: string, value: number, watch = false, device?: DeviceKind): HealthRecord => ({
  kind: "quantity",
  type: "steps",
  source,
  watch,
  ...(device ? { device } : {}),
  start,
  end,
  value,
  unit: "count",
});
const sleep = (source: string, start: string, end: string, stage: SleepStage = "unspecified"): HealthRecord => ({ kind: "sleep", source, start, end, stage });
const breaths = (start: string, value: number): HealthRecord => ({ kind: "respiratory", start, value });
const temp = (end: string, celsius: number): HealthRecord => ({ kind: "wristTemp", end, celsius });
const summary = (date: string, activeEnergy = 500, exerciseMin = 30, activeEnergyUnit = "kcal"): HealthRecord => ({
  kind: "summary",
  date,
  activeEnergy,
  activeEnergyUnit,
  exerciseMin,
});

function run(...records: HealthRecord[]): HealthDay[] {
  const agg = new HealthAggregator();
  for (const r of records) agg.add(r);
  return agg.days();
}

describe("HealthAggregator", () => {
  it("takes the larger of two sources in the same hour, not the sum", () => {
    expect(run(steps("Phone", `${D} 09:00:00`, `${D} 09:30:00`, 400), steps("Watch", `${D} 09:00:00`, `${D} 09:30:00`, 380, true))).toEqual([
      { date: D, steps: 400 },
    ]);
  });

  it("sums different hours, whichever source wins each", () => {
    const days = run(
      steps("Phone", `${D} 08:10:00`, `${D} 08:20:00`, 100),
      steps("Watch", `${D} 09:10:00`, `${D} 09:20:00`, 300, true),
      steps("Phone", `${D} 09:40:00`, `${D} 09:50:00`, 50),
    );
    expect(days).toEqual([{ date: D, steps: 400 }]);
  });

  it("splits a record across an hour boundary by time", () => {
    const days = run(steps("Phone", `${D} 09:50:00`, `${D} 10:20:00`, 600), steps("Watch", `${D} 10:00:00`, `${D} 10:10:00`, 300, true));
    expect(days).toEqual([{ date: D, steps: 600 }]);
  });

  it("splits a record across midnight", () => {
    expect(run(steps("Phone", `${D} 23:40:00`, "2025-03-05 00:10:00", 900))).toEqual([
      { date: D, steps: 600 },
      { date: "2025-03-05", steps: 300 },
    ]);
  });

  it("puts a zero-length record in its start hour", () => {
    expect(run(steps("Phone", `${D} 09:15:00`, `${D} 09:15:00`, 7))).toEqual([{ date: D, steps: 7 }]);
  });

  it("counts a record whose wall clock runs backwards across a clock change, in its start hour", () => {
    // 40 real seconds across the fall-back hour: 01:59:30 -0500 to 01:00:10 -0600. Offsets are dropped, so the end looks earlier.
    const distance: HealthRecord = { kind: "quantity", type: "distance", source: "Phone", watch: false, start: `${D} 01:59:30`, end: `${D} 01:00:10`, value: 0.03, unit: "km" };
    expect(run(steps("Phone", `${D} 01:59:30`, `${D} 01:00:10`, 40), distance)).toEqual([{ date: D, steps: 40, distance_km: 0.03 }]);
    // It still counts as wearing the Watch, so the day's ring totals stay in.
    expect(run(summary(D), steps("Watch", `${D} 01:59:30`, `${D} 01:00:10`, 40, true))).toEqual([{ date: D, steps: 40, active_kcal: 500, exercise_min: 30 }]);
  });

  it("converts miles to kilometers and rounds to two decimals", () => {
    const record: HealthRecord = { kind: "quantity", type: "distance", source: "Phone", watch: false, start: `${D} 09:00:00`, end: `${D} 09:10:00`, value: 1, unit: "mi" };
    expect(run(record)).toEqual([{ date: D, distance_km: 1.61 }]);
  });

  it("takes ring totals only on days the Watch was worn", () => {
    const days = run(summary("2025-03-03"), summary(D), summary("2025-03-05"), steps("Watch", `${D} 09:00:00`, `${D} 09:10:00`, 100, true));
    expect(days).toEqual([{ date: D, steps: 100, active_kcal: 500, exercise_min: 30 }]);
  });

  it("converts kilojoules to kilocalories", () => {
    const watch = steps("Watch", `${D} 09:00:00`, `${D} 09:10:00`, 100, true);
    expect(run(watch, summary(D, 418.4, 30, "kJ"))[0]?.active_kcal).toBe(100);
    expect(run(watch, summary(D, 300, 30, "Cal"))[0]?.active_kcal).toBe(300);
    expect(run(watch, summary(D, 300, 30, "kcal"))[0]?.active_kcal).toBe(300);
  });

  it("counts overlapping sleep from two sources once", () => {
    const days = run(sleep("Watch", "2025-03-03 23:00:00", `${D} 06:00:00`), sleep("Phone", `${D} 05:00:00`, `${D} 07:00:00`));
    expect(days).toEqual([{ date: D, sleep_min: 480 }]);
  });

  it("ignores InBed and Awake", () => {
    expect(run(sleep("Watch", `${D} 01:00:00`, `${D} 06:00:00`, "other"))).toEqual([]);
    const days = run(sleep("Watch", `${D} 01:00:00`, `${D} 06:00:00`, "other"), steps("Phone", `${D} 09:00:00`, `${D} 09:10:00`, 10));
    expect(days[0]).not.toHaveProperty("sleep_min");
    expect(run(sleep("Watch", `${D} 01:00:00`, `${D} 06:00:00`, "awake"), steps("Phone", `${D} 09:00:00`, `${D} 09:10:00`, 10))).toEqual([
      { date: D, steps: 10 },
    ]);
  });

  it("skips an asleep interval that ends at or before its start", () => {
    expect(run(sleep("Watch", `${D} 06:00:00`, `${D} 06:00:00`), sleep("Watch", `${D} 07:00:00`, `${D} 05:00:00`))).toEqual([]);
    expect(run(sleep("Watch", `${D} 01:00:00`, `${D} 06:00:00`), sleep("Watch", `${D} 07:00:00`, `${D} 05:00:00`))).toEqual([
      { date: D, sleep_min: 300 },
    ]);
  });

  it("files a nap under the same day and a night under the morning", () => {
    const days = run(sleep("Watch", `${D} 14:00:00`, `${D} 14:30:00`), sleep("Watch", `${D} 23:30:00`, "2025-03-05 06:30:00"));
    expect(days).toEqual([
      { date: D, sleep_min: 30 },
      { date: "2025-03-05", sleep_min: 420 },
    ]);
  });

  it("files an interval ending exactly at 18:00 under that day", () => {
    expect(run(sleep("Watch", `${D} 17:00:00`, `${D} 18:00:00`))).toEqual([{ date: D, sleep_min: 60 }]);
  });

  it("leaves out days with no measures and never writes zeros", () => {
    const days = run(summary("2025-03-03"), steps("Phone", `${D} 09:00:00`, `${D} 09:10:00`, 10));
    expect(days).toHaveLength(1);
    expect(Object.keys(days[0]!)).toEqual(["date", "steps"]);
  });

  it("rounds steps, calories, exercise and sleep to whole numbers", () => {
    const days = run(
      steps("Watch", `${D} 09:00:00`, `${D} 09:10:00`, 10.6, true),
      summary(D, 99.5, 29.6),
      sleep("Watch", `${D} 01:00:00`, `${D} 01:00:40`),
    );
    expect(days).toEqual([{ date: D, steps: 11, active_kcal: 100, exercise_min: 30, sleep_min: 1 }]);
  });
});

describe("StepRecords", () => {
  const ms = (time: string) => wallMs(`${D} ${time}`);
  const records = (...rows: [source: string, start: string, end: string, value: number][]) => {
    const r = new StepRecords();
    for (const [source, start, end, value] of rows) r.add(source, ms(start), ms(end), value);
    return r;
  };

  it("takes the largest source's total, not the sum", () => {
    const r = records(["A", "09:00:00", "09:40:00", 4000], ["B", "09:00:00", "09:20:00", 1500], ["B", "09:20:00", "10:00:00", 3000]);
    expect(r.stepsIn(ms("09:00:00"), ms("09:40:00"))).toBe(4000);
    expect(r.stepsIn(ms("09:20:00"), ms("10:00:00"))).toBe(3000); // A: 2,000; B: 3,000
  });

  it("counts a record in proportion to its overlap", () => {
    expect(records(["A", "08:40:00", "09:20:00", 1000]).stepsIn(ms("09:00:00"), ms("09:40:00"))).toBe(500);
  });

  it("counts a zero-length record inside the window whole", () => {
    expect(records(["A", "09:10:00", "09:10:00", 30]).stepsIn(ms("09:00:00"), ms("09:40:00"))).toBe(30);
  });

  it("finds a long record that starts well before the window", () => {
    const r = records(["A", "05:00:00", "10:00:00", 3000], ["A", "09:50:00", "09:55:00", 10]);
    expect(r.stepsIn(ms("09:00:00"), ms("09:30:00"))).toBe(300);
  });

  it("is null when no record overlaps", () => {
    const r = records(["A", "07:00:00", "08:00:00", 100], ["A", "09:40:00", "10:00:00", 100]);
    expect(r.stepsIn(ms("09:00:00"), ms("09:40:00"))).toBeNull();
  });

  it("estimates 500 walks among 200,000 records in under a second", () => {
    const r = new StepRecords();
    const start = wallMs("2024-01-01 00:00:00");
    const span = 2 * 365 * 24 * 3_600_000;
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 200_000; i++) {
      const s = start + Math.floor(random() * span);
      r.add(i % 2 ? "Phone" : "Watch", s, s + 600_000, 100);
    }
    const t0 = performance.now();
    for (let i = 0; i < 500; i++) {
      const s = start + Math.floor((i / 500) * span);
      r.stepsIn(s, s + 2_400_000);
    }
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe("HealthAggregator step records", () => {
  it("keeps each step record for workout estimates", () => {
    const agg = new HealthAggregator();
    agg.add(steps("Phone", `${D} 09:00:00`, `${D} 09:10:00`, 400));
    expect(agg.steps.stepsIn(wallMs(`${D} 09:00:00`), wallMs(`${D} 09:10:00`))).toBe(400);
  });

  it("keeps a record whose wall clock runs backwards across a clock change for workout estimates", () => {
    const agg = new HealthAggregator();
    agg.add(steps("Phone", `${D} 01:59:30`, `${D} 01:00:10`, 40, false, "iPhone"));
    expect(agg.steps.stepsIn(wallMs(`${D} 01:30:00`), wallMs(`${D} 02:00:00`))).toBe(40);
    expect(agg.devices).toEqual(new Map([["Phone", "iPhone"]]));
  });

  it("learns which sources are devices from their step records only", () => {
    const agg = new HealthAggregator();
    agg.add(steps("My Watch", `${D} 09:00:00`, `${D} 09:10:00`, 400, true, "Apple Watch"));
    agg.add(steps("My Phone", `${D} 09:00:00`, `${D} 09:10:00`, 400, false, "iPhone"));
    agg.add(steps("App", `${D} 09:00:00`, `${D} 09:10:00`, 400));
    agg.add({ kind: "quantity", type: "distance", source: "Strava", watch: false, device: "iPhone", start: `${D} 09:00:00`, end: `${D} 09:10:00`, value: 1, unit: "km" });
    expect(agg.devices).toEqual(new Map([["My Watch", "Apple Watch"], ["My Phone", "iPhone"]]));
  });
});

it("treats walks, runs and hikes as on foot", () => {
  expect([...ON_FOOT].sort()).toEqual(["Hiking", "Running", "Walking"]);
});

const weight = (source: string, start: string, value: number, unit: "lb" | "kg" = "lb"): HealthRecord => ({ kind: "weight", source, start, value, unit });
const restingHr = (start: string, value: number): HealthRecord => ({ kind: "restingHr", start, value });

describe("HealthAggregator body weight and resting heart rate", () => {
  it("prefers the scale over MacroFactor on the same day", () => {
    expect(run(weight("VeSync", `${D} 07:00:00`, 150), weight("MacroFactor", `${D} 06:00:00`, 151))).toEqual([{ date: D, weight_kg: 68.04 }]);
  });

  it("prefers Lose It! over Hevy when the scale and MacroFactor are absent", () => {
    expect(run(weight("Hevy", `${D} 07:00:00`, 150), weight("Lose It!", `${D} 08:00:00`, 152))).toEqual([{ date: D, weight_kg: 68.95 }]);
  });

  it("takes the scale's first reading of the day", () => {
    expect(run(weight("VeSync", `${D} 21:00:00`, 149), weight("VeSync", `${D} 07:00:00`, 150))).toEqual([{ date: D, weight_kg: 68.04 }]);
  });

  it("ranks an unknown or blank source after Hevy", () => {
    expect(run(weight("", `${D} 06:00:00`, 140), weight("Hevy", `${D} 07:00:00`, 150))).toEqual([{ date: D, weight_kg: 68.04 }]);
    expect(run(weight("", `${D} 06:00:00`, 140))).toEqual([{ date: D, weight_kg: 63.5 }]);
  });

  it("converts kilograms and pounds", () => {
    expect(run(weight("VeSync", `${D} 07:00:00`, 68.5, "kg"))).toEqual([{ date: D, weight_kg: 68.5 }]);
    expect(toKilograms(150, "lb")).toBeCloseTo(68.0389, 4);
    expect(toKilograms(70, "kg")).toBe(70);
  });

  it("averages two resting heart rates in a day", () => {
    expect(run(restingHr(`${D} 08:00:00`, 57), restingHr(`${D} 20:00:00`, 60))).toEqual([{ date: D, resting_hr: 59 }]);
  });

  it("writes a day that has only a weight", () => {
    const days = run(weight("VeSync", `${D} 07:00:00`, 150), steps("Phone", "2025-03-05 09:00:00", "2025-03-05 09:30:00", 400));
    expect(days[0]).toEqual({ date: D, weight_kg: 68.04 });
  });

  it("files a weight under its own wall-clock day", () => {
    expect(run(weight("VeSync", "2025-03-04 23:30:00", 150))).toEqual([{ date: "2025-03-04", weight_kg: 68.04 }]);
  });
});

describe("pickWeight", () => {
  it("lists the sources in the scale-first order", () => {
    expect(WEIGHT_SOURCE_ORDER).toEqual(["VeSync", "MacroFactor", "Lose It!", "Hevy"]);
  });

  it("treats two unlisted sources as equal and takes the earlier reading", () => {
    expect(pickWeight([{ source: "B", start: `${D} 09:00:00`, kg: 70 }, { source: "A", start: `${D} 08:00:00`, kg: 71 }])).toBe(71);
  });
});

const N = "2025-03-03"; // the evening before D
const noStages = { core_min: 0, deep_min: 0, rem_min: 0, awake_min: 0 };

describe("HealthAggregator sleep stages", () => {
  it("takes stages from the Watch and leaves time asleep unchanged", () => {
    const days = run(
      sleep("Watch", `${N} 23:00:00`, `${D} 02:00:00`, "core"),
      sleep("Watch", `${D} 02:00:00`, `${D} 03:00:00`, "deep"),
      sleep("Watch", `${D} 03:00:00`, `${D} 05:00:00`, "rem"),
      sleep("Watch", `${D} 05:00:00`, `${D} 05:15:00`, "awake"),
      sleep("Phone", `${N} 22:30:00`, `${D} 06:00:00`),
    );
    expect(days).toEqual([{ date: D, sleep_min: 450, core_min: 180, deep_min: 60, rem_min: 120, awake_min: 15 }]);
  });

  it("takes one source's stages and never adds two", () => {
    const days = run(
      sleep("A", `${D} 00:00:00`, `${D} 02:00:00`, "core"),
      sleep("A", `${D} 02:00:00`, `${D} 02:30:00`, "deep"),
      sleep("A", `${D} 02:30:00`, `${D} 03:30:00`, "rem"),
      sleep("B", `${D} 00:00:00`, `${D} 01:40:00`, "core"),
      sleep("B", `${D} 01:40:00`, `${D} 02:00:00`, "deep"),
      sleep("B", `${D} 02:00:00`, `${D} 02:40:00`, "rem"),
      sleep("B", `${D} 02:40:00`, `${D} 03:40:00`, "awake"),
    );
    expect(days).toEqual([{ date: D, sleep_min: 210, core_min: 100, deep_min: 20, rem_min: 40, awake_min: 60 }]);
  });

  it("writes no stages for a night without them", () => {
    expect(run(sleep("Phone", `${N} 23:00:00`, `${D} 06:00:00`))).toEqual([{ date: D, sleep_min: 420 }]);
  });

  it("writes no stages from a source with only Awake", () => {
    const days = run(sleep("Sleep App", `${N} 22:30:00`, `${N} 23:00:00`, "awake"), sleep("Sleep App", `${N} 23:00:00`, `${D} 06:00:00`));
    expect(days).toEqual([{ date: D, sleep_min: 420 }]);
  });

  it("merges overlapping intervals of one stage within a source", () => {
    const days = run(sleep("Watch", `${D} 01:00:00`, `${D} 02:00:00`, "deep"), sleep("Watch", `${D} 01:30:00`, `${D} 02:30:00`, "deep"));
    expect(days).toEqual([{ date: D, sleep_min: 90, ...noStages, deep_min: 90 }]);
  });

  it("files stages under the morning and a nap's under its own day", () => {
    const days = run(sleep("Watch", `${D} 14:00:00`, `${D} 14:30:00`, "core"), sleep("Watch", `${D} 23:30:00`, "2025-03-05 06:30:00", "core"));
    expect(days).toEqual([
      { date: D, sleep_min: 30, ...noStages, core_min: 30 },
      { date: "2025-03-05", sleep_min: 420, ...noStages, core_min: 420 },
    ]);
  });

  it("skips a stage interval that ends at or before its start", () => {
    const days = run(
      sleep("Watch", `${D} 01:00:00`, `${D} 06:00:00`, "core"),
      sleep("Watch", `${D} 06:00:00`, `${D} 06:00:00`, "deep"),
      sleep("Watch", `${D} 07:00:00`, `${D} 05:00:00`, "rem"),
      sleep("Watch", `${D} 08:00:00`, `${D} 07:00:00`, "awake"),
    );
    expect(days).toEqual([{ date: D, sleep_min: 300, ...noStages, core_min: 300 }]);
  });
});

describe("HealthAggregator respiratory rate", () => {
  const night = sleep("Watch", `${N} 23:00:00`, `${D} 06:00:00`);

  it("averages respiratory readings during sleep only", () => {
    expect(run(night, breaths(`${D} 01:00:00`, 14), breaths(`${D} 04:00:00`, 15), breaths(`${D} 12:00:00`, 20))).toEqual([
      { date: D, sleep_min: 420, resp_rate: 14.5 },
    ]);
  });

  it("counts a respiratory reading at the edge of sleep", () => {
    expect(run(night, breaths(`${N} 23:00:00`, 14), breaths(`${D} 06:00:00`, 16))).toEqual([{ date: D, sleep_min: 420, resp_rate: 15 }]);
  });

  it("writes no respiratory rate on a night with no sleep", () => {
    expect(run(breaths(`${D} 01:00:00`, 14), breaths(`${D} 04:00:00`, 15))).toEqual([]);
  });

  it("files a nap's respiratory reading under the nap's day", () => {
    const days = run(
      sleep("Watch", `${D} 14:00:00`, `${D} 14:30:00`),
      breaths(`${D} 14:10:00`, 15),
      sleep("Watch", `${D} 23:30:00`, "2025-03-05 06:30:00"),
      breaths("2025-03-05 02:00:00", 13),
    );
    expect(days).toEqual([
      { date: D, sleep_min: 30, resp_rate: 15 },
      { date: "2025-03-05", sleep_min: 420, resp_rate: 13 },
    ]);
  });

  it("rounds respiratory rate to one decimal", () => {
    expect(run(night, breaths(`${D} 01:00:00`, 14), breaths(`${D} 02:00:00`, 15), breaths(`${D} 03:00:00`, 15))).toEqual([
      { date: D, sleep_min: 420, resp_rate: 14.7 },
    ]);
  });
});

describe("HealthAggregator wrist temperature", () => {
  it("averages two wrist temperatures in a night", () => {
    expect(run(temp(`${D} 06:00:00`, 35.1), temp(`${D} 07:00:00`, 35.4))).toEqual([{ date: D, wrist_temp_c: 35.25 }]);
  });

  it("files a wrist temperature under the morning its night ends", () => {
    expect(run(temp("2025-03-04 06:30:00", 35.2))).toEqual([{ date: D, wrist_temp_c: 35.2 }]);
  });
});

describe("pickStages", () => {
  const totals = (core: number, deep: number, rem: number, awake: number): StageTotals => ({ core, deep, rem, awake });

  it("breaks a tie by source name", () => {
    const a = totals(60, 20, 20, 0);
    const b = totals(50, 20, 20, 10);
    expect(pickStages(new Map([["B", b], ["A", a]]))).toBe(a);
  });

  it("is null when no source has core, deep or REM", () => {
    expect(pickStages(new Map([["Sleep App", totals(0, 0, 0, 30)]]))).toBeNull();
    expect(pickStages(new Map())).toBeNull();
  });
});
