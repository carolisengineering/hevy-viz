import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExportReadError, exportXmlLines, importLines, parseLine } from "./read-export.ts";

const device = (model: string) =>
  `device="&lt;&lt;HKDevice: 0x1&gt;, name:Apple Watch, manufacturer:Apple Inc., model:${model}, hardware:Watch6,1&gt;"`;
const step = (extra = "", unit = "count") =>
  `<Record type="HKQuantityTypeIdentifierStepCount" sourceName="Test Watch" ${extra} unit="${unit}" startDate="2025-03-04 09:00:00 -0600" endDate="2025-03-04 09:10:00 -0600" value="412"/>`;
const sleepLine = (value: string) =>
  `<Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Watch" startDate="2025-03-03 23:00:00 -0600" endDate="2025-03-04 06:00:00 -0600" value="${value}"/>`;

const bodyMass = (unit = "lb", type = "BodyMass", value = "150.2") =>
  `<Record type="HKQuantityTypeIdentifier${type}" sourceName="Test Scale" unit="${unit}" creationDate="2025-03-04 07:01:00 -0600" startDate="2025-03-04 07:00:00 -0600" endDate="2025-03-04 07:00:00 -0600" value="${value}"/>`;
const restingLine = (unit = "count/min") =>
  `<Record type="HKQuantityTypeIdentifierRestingHeartRate" sourceName="Test Watch" unit="${unit}" startDate="2025-03-04 00:00:00 -0600" endDate="2025-03-04 23:59:00 -0600" value="58"/>`;

const respLine = (unit = "count/min") =>
  `<Record type="HKQuantityTypeIdentifierRespiratoryRate" sourceName="Test Watch" unit="${unit}" startDate="2025-03-04 02:10:00 -0600" endDate="2025-03-04 02:10:00 -0600" value="14.2"/>`;
const tempLine = (unit = "degC", value = "35.2") =>
  `<Record type="HKQuantityTypeIdentifierAppleSleepingWristTemperature" sourceName="Test Watch" unit="${unit}" startDate="2025-03-03 23:30:00 -0600" endDate="2025-03-04 06:30:00 -0600" value="${value}"/>`;

async function* gen(lines: string[]) {
  for (const l of lines) yield l;
}

describe("parseLine", () => {
  it("parses a Watch StepCount record", () => {
    expect(parseLine(`  ${step(device("Watch"))}`)).toEqual({
      kind: "quantity",
      type: "steps",
      source: "Test Watch",
      watch: true,
      device: "Apple Watch",
      start: "2025-03-04 09:00:00",
      end: "2025-03-04 09:10:00",
      value: 412,
      unit: "count",
    });
  });

  it("marks an iPhone or deviceless record as not Watch", () => {
    expect(parseLine(step(device("iPhone")))).toMatchObject({ watch: false });
    expect(parseLine(step())).toMatchObject({ watch: false });
  });

  it("names the device a record came from: Apple Watch, iPhone, or none", () => {
    expect(parseLine(step(device("iPhone")))).toMatchObject({ device: "iPhone" });
    expect(parseLine(step(device("iPad")))).not.toHaveProperty("device");
    expect(parseLine(step())).not.toHaveProperty("device");
  });

  it("parses self-closing tags and tags that open children", () => {
    expect(parseLine(step())).not.toBeNull();
    expect(parseLine(step().replace("/>", ">"))).not.toBeNull();
  });

  it("decodes named and numeric entities in sourceName", () => {
    const line = `<Record type="HKQuantityTypeIdentifierStepCount" sourceName="A &amp; B&#8217;s &#x41;" unit="count" startDate="2025-03-04 09:00:00 -0600" endDate="2025-03-04 09:10:00 -0600" value="1"/>`;
    expect(parseLine(line)).toMatchObject({ source: "A & B’s A" });
  });

  it("parses distance in km and mi", () => {
    const line = (unit: string) =>
      `<Record type="HKQuantityTypeIdentifierDistanceWalkingRunning" sourceName="P" unit="${unit}" startDate="2025-03-04 09:00:00 -0600" endDate="2025-03-04 09:10:00 -0600" value="1.5"/>`;
    expect(parseLine(line("km"))).toMatchObject({ type: "distance", value: 1.5, unit: "km" });
    expect(parseLine(line("mi"))).toMatchObject({ type: "distance", unit: "mi" });
  });

  it("reads sleep values", () => {
    expect(parseLine(sleepLine("HKCategoryValueSleepAnalysisAsleepREM"))).toEqual({
      kind: "sleep",
      source: "Watch",
      start: "2025-03-03 23:00:00",
      end: "2025-03-04 06:00:00",
      stage: "rem",
    });
    expect(parseLine(sleepLine("HKCategoryValueSleepAnalysisInBed"))).toMatchObject({ stage: "other" });
    expect(parseLine(sleepLine("HKCategoryValueSleepAnalysisAwake"))).toMatchObject({ stage: "awake" });
  });

  it("reads each sleep stage", () => {
    const stage = (value: string) => (parseLine(sleepLine(`HKCategoryValueSleepAnalysis${value}`)) as { stage: string }).stage;
    expect(stage("AsleepCore")).toBe("core");
    expect(stage("AsleepDeep")).toBe("deep");
    expect(stage("AsleepREM")).toBe("rem");
    expect(stage("Awake")).toBe("awake");
    expect(stage("Asleep")).toBe("unspecified");
    expect(stage("AsleepUnspecified")).toBe("unspecified");
    expect(stage("AsleepLight")).toBe("unspecified");
    expect(stage("InBed")).toBe("other");
  });

  it("parses a RespiratoryRate record", () => {
    expect(parseLine(respLine())).toEqual({ kind: "respiratory", start: "2025-03-04 02:10:00", value: 14.2 });
    expect(() => parseLine(respLine("count/s"))).toThrow(/RespiratoryRate.*unit/);
  });

  it("parses a wrist temperature in degC and degF", () => {
    expect(parseLine(tempLine())).toEqual({ kind: "wristTemp", end: "2025-03-04 06:30:00", celsius: 35.2 });
    expect((parseLine(tempLine("degF", "95.36")) as { celsius: number }).celsius).toBeCloseTo(35.2, 6);
    expect(() => parseLine(tempLine("K", "308.35"))).toThrow(/AppleSleepingWristTemperature.*unit/);
  });

  it("parses ActivitySummary and ExportDate", () => {
    expect(
      parseLine(
        `<ActivitySummary dateComponents="2025-03-04" activeEnergyBurned="512.5" activeEnergyBurnedGoal="600" activeEnergyBurnedUnit="kcal" appleExerciseTime="31" appleStandHours="10"/>`,
      ),
    ).toEqual({ kind: "summary", date: "2025-03-04", activeEnergy: 512.5, activeEnergyUnit: "kcal", exerciseMin: 31 });
    expect(parseLine(`<ExportDate value="2026-11-25 10:30:00 -0600"/>`)).toEqual({ kind: "exportDate", date: "2026-11-25" });
  });

  it("parses a BodyMass record in lb", () => {
    expect(parseLine(` ${bodyMass()}`)).toEqual({ kind: "weight", source: "Test Scale", start: "2025-03-04 07:00:00", value: 150.2, unit: "lb" });
    expect(parseLine(bodyMass("kg"))).toMatchObject({ kind: "weight", unit: "kg" });
  });

  it("rejects a BodyMass unit other than lb or kg", () => {
    expect(() => parseLine(bodyMass("g"))).toThrow(/BodyMass.*unit/);
    expect(() => parseLine(bodyMass("g"))).not.toThrow(/150/);
  });

  it("parses a RestingHeartRate record", () => {
    expect(parseLine(restingLine())).toEqual({ kind: "restingHr", start: "2025-03-04 00:00:00", value: 58 });
    expect(() => parseLine(restingLine("count/s"))).toThrow(/RestingHeartRate.*unit/);
  });

  it("ignores BodyMassIndex, LeanBodyMass and BodyFatPercentage", () => {
    expect(parseLine(bodyMass("count", "BodyMassIndex", "22.1"))).toBeNull();
    expect(parseLine(bodyMass("lb", "LeanBodyMass"))).toBeNull();
    expect(parseLine(bodyMass("%", "BodyFatPercentage", "0.2"))).toBeNull();
  });

  it("returns null for anything else", () => {
    expect(parseLine(`<Record type="HKQuantityTypeIdentifierHeartRate" unit="count/min" value="60"/>`)).toBeNull();
    expect(parseLine(`<Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30"/>`)).toBeNull();
    expect(parseLine(`<ClinicalRecord type="x"/>`)).toBeNull();
    expect(parseLine(`<MetadataEntry key="k" value="v"/>`)).toBeNull();
    expect(parseLine("")).toBeNull();
    expect(parseLine("   ")).toBeNull();
  });

  it("throws on an unknown distance unit, naming the record type but not the value", () => {
    const line = `<Record type="HKQuantityTypeIdentifierDistanceWalkingRunning" sourceName="P" unit="m" startDate="2025-03-04 09:00:00 -0600" endDate="2025-03-04 09:10:00 -0600" value="1500"/>`;
    expect(() => parseLine(line)).toThrow(/DistanceWalkingRunning.*unit/);
    expect(() => parseLine(line)).not.toThrow(/1500/);
  });

  it("throws on an unknown steps unit and an unknown energy unit", () => {
    expect(() => parseLine(step("", "kg"))).toThrow(/StepCount.*unit/);
    expect(() =>
      parseLine(`<ActivitySummary dateComponents="2025-03-04" activeEnergyBurned="5" activeEnergyBurnedUnit="J" appleExerciseTime="3"/>`),
    ).toThrow(/ActivitySummary.*unit/);
  });

  it("throws on a malformed date without echoing it", () => {
    const line = step().replace("2025-03-04 09:00:00 -0600", "04/03/2025 9am");
    expect(() => parseLine(line)).toThrow(/StepCount.*date/);
    expect(() => parseLine(line)).not.toThrow(/9am/);
    expect(() => parseLine(`<ExportDate value="yesterday"/>`)).toThrow(/ExportDate.*date/);
  });
});

describe("importLines", () => {
  const doc = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<HealthData locale="en_US">`,
    ` <ExportDate value="2026-11-25 10:30:00 -0600"/>`,
    ` ${step(device("Watch"))}`,
    ` <Record type="HKQuantityTypeIdentifierDistanceWalkingRunning" sourceName="Test Watch" ${device("Watch")} unit="mi" startDate="2025-03-04 09:00:00 -0600" endDate="2025-03-04 09:10:00 -0600" value="1"/>`,
    ` ${sleepLine("HKCategoryValueSleepAnalysisAsleepCore")}`,
    ` ${sleepLine("HKCategoryValueSleepAnalysisInBed")}`,
    ` <Record type="HKQuantityTypeIdentifierHeartRate" unit="count/min" startDate="2025-03-04 09:00:00 -0600" endDate="2025-03-04 09:00:00 -0600" value="60"/>`,
    ` <Workout workoutActivityType="HKWorkoutActivityTypeTraditionalStrengthTraining" duration="30" durationUnit="min" sourceName="Hevy" startDate="2025-03-04 18:00:00 -0600" endDate="2025-03-04 18:30:00 -0600">`,
    `  <MetadataEntry key="k" value="v"/>`,
    ` </Workout>`,
    ` <ActivitySummary dateComponents="2025-03-04" activeEnergyBurned="500" activeEnergyBurnedUnit="kcal" appleExerciseTime="30"/>`,
    ` ${bodyMass()}`,
    ` ${restingLine()}`,
    ` ${respLine()}`,
    ` ${tempLine()}`,
  ];

  it("aggregates the wanted lines into a dataset", async () => {
    const progress: number[] = [];
    const dataset = await importLines(gen(doc), new Date("2026-11-25T17:00:00Z"), (n) => progress.push(n));
    expect(dataset).toEqual({
      source: "apple-health",
      imported_at: "2026-11-25T17:00:00.000Z",
      export_date: "2026-11-25",
      days: [{ date: "2025-03-04", steps: 412, distance_km: 1.61, active_kcal: 500, exercise_min: 30, sleep_min: 420, core_min: 420, deep_min: 0, rem_min: 0, awake_min: 0, weight_kg: 68.13, resting_hr: 58, resp_rate: 14.2, wrist_temp_c: 35.2 }],
      workouts: [],
    });
    expect(progress.at(-1)).toBe(doc.length);
  });

  it("adds the export's workouts", async () => {
    const walk = [
      ` <Workout workoutActivityType="HKWorkoutActivityTypeWalking" duration="40" durationUnit="min" sourceName="Strava" startDate="2025-03-04 07:00:00 -0600" endDate="2025-03-04 07:40:00 -0600">`,
      `  <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" startDate="2025-03-04 07:00:00 -0600" endDate="2025-03-04 07:40:00 -0600" sum="150" unit="Cal"/>`,
      ` </Workout>`,
    ];
    const dataset = await importLines(gen([...doc, ...walk]), new Date("2026-11-25T17:00:00Z"));
    expect(dataset.workouts).toEqual([
      { type: "Walking", app: "Strava", start: "2025-03-04T13:00:00.000Z", end: "2025-03-04T13:40:00.000Z", minutes: 40, kcal: 150 },
    ]);
  });

  it("saves workouts from the person's own devices without the devices' names", async () => {
    // Device names hold the owner's name in any language, or whatever they renamed the device to.
    const sources = ["Apple Watch von Test Person", "Test Person’s Watch", "Test Person’s iPhone"];
    const models = ["Watch", "Watch", "iPhone"];
    const lines = sources.flatMap((source, i) => [
      ` <Record type="HKQuantityTypeIdentifierStepCount" sourceName="${source}" ${device(models[i]!)} unit="count" startDate="2025-03-04 09:00:00 -0600" endDate="2025-03-04 09:10:00 -0600" value="10"/>`,
      ` <Workout workoutActivityType="HKWorkoutActivityTypeYoga" duration="30" durationUnit="min" sourceName="${source}" startDate="2025-03-04 1${i}:00:00 -0600" endDate="2025-03-04 1${i}:30:00 -0600">`,
      ` </Workout>`,
    ]);
    const dataset = await importLines(gen([...doc, ...lines]), new Date("2026-11-25T17:00:00Z"));
    expect(dataset.workouts!.map((w) => w.app)).toEqual(["Apple Watch", "Apple Watch", "iPhone"]);
    expect(JSON.stringify(dataset)).not.toContain("Test Person");
  });

  it("keeps an app's name even when its distance records name the iPhone", async () => {
    // Only step records identify devices: apps that write distance can tag it with the phone they ran on.
    const lines = [
      ` <Record type="HKQuantityTypeIdentifierDistanceWalkingRunning" sourceName="Strava" ${device("iPhone")} unit="km" startDate="2025-03-04 07:00:00 -0600" endDate="2025-03-04 07:40:00 -0600" value="3"/>`,
      ` <Workout workoutActivityType="HKWorkoutActivityTypeWalking" duration="40" durationUnit="min" sourceName="Strava" startDate="2025-03-04 07:00:00 -0600" endDate="2025-03-04 07:40:00 -0600">`,
      ` </Workout>`,
    ];
    const dataset = await importLines(gen([...doc, ...lines]), new Date("2026-11-25T17:00:00Z"));
    expect(dataset.workouts![0]!.app).toBe("Strava");
  });

  it("estimates steps for walks only, rounded to 100", async () => {
    const at = (time: string) => `2025-03-05 ${time} -0600`;
    const stepRecord = (start: string, end: string, value: number) =>
      ` <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Phone" unit="count" startDate="${at(start)}" endDate="${at(end)}" value="${value}"/>`;
    const workout = (type: string, start: string, end: string) => [
      ` <Workout workoutActivityType="HKWorkoutActivityType${type}" duration="40" durationUnit="min" sourceName="Strava" startDate="${at(start)}" endDate="${at(end)}">`,
      ` </Workout>`,
    ];
    const dataset = await importLines(
      gen([
        ...doc,
        stepRecord("07:00:00", "07:20:00", 2000),
        stepRecord("07:20:00", "07:40:00", 2040),
        ...workout("Walking", "07:00:00", "07:40:00"),
        ...workout("Yoga", "07:00:00", "07:40:00"),
        ...workout("Walking", "12:00:00", "12:40:00"),
      ]),
      new Date("2026-11-25T17:00:00Z"),
    );
    const [walk, yoga, laterWalk] = dataset.workouts!;
    expect(walk).toMatchObject({ type: "Walking", steps: 4000 });
    expect(yoga).not.toHaveProperty("steps");
    expect(laterWalk).not.toHaveProperty("steps");
  });

  it("gives a workout's parse error its line number", async () => {
    const bad = ` <Workout workoutActivityType="HKWorkoutActivityTypeWalking" sourceName="Strava" startDate="soon" endDate="later">`;
    await expect(importLines(gen([doc[0]!, bad]), new Date())).rejects.toThrow(/line 2.*Workout.*date/i);
  });

  it("refuses an export with no ExportDate line, naming no values", async () => {
    await expect(importLines(gen(doc.filter((l) => !l.includes("<ExportDate"))), new Date())).rejects.toThrow(
      "The export has no export date, so nothing was written.",
    );
  });

  it("refuses an export with no wanted records", async () => {
    await expect(importLines(gen([doc[0]!, doc[2]!]), new Date())).rejects.toThrow("The export has no days of data, so nothing was written.");
  });

  it("lets a parse error propagate with the line number", async () => {
    await expect(importLines(gen([doc[0]!, step("", "kg")]), new Date())).rejects.toThrow(/line 2.*StepCount.*unit/i);
  });
});

describe("exportXmlLines", () => {
  const dirs: string[] = [];
  const temp = async () => {
    const dir = await mkdtemp(join(tmpdir(), "read-export-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });
  const collect = async (it: AsyncIterable<string>) => {
    const out: string[] = [];
    for await (const l of it) out.push(l);
    return out;
  };

  it("streams the lines of apple_health_export/export.xml", async () => {
    const dir = await temp();
    await mkdir(join(dir, "src/apple_health_export"), { recursive: true });
    await writeFile(join(dir, "src/apple_health_export/export.xml"), "one\ntwo\nthree\n");
    const zip = join(dir, "export.zip");
    expect(spawnSync("zip", ["-qr", zip, "apple_health_export"], { cwd: join(dir, "src") }).status).toBe(0);
    expect(await collect(exportXmlLines(zip))).toEqual(["one", "two", "three"]);
  });

  it("rejects when the entry is missing", async () => {
    const dir = await temp();
    await mkdir(join(dir, "src"));
    await writeFile(join(dir, "src/other.xml"), "x\n");
    const zip = join(dir, "export.zip");
    expect(spawnSync("zip", ["-qr", zip, "other.xml"], { cwd: join(dir, "src") }).status).toBe(0);
    await expect(collect(exportXmlLines(zip))).rejects.toBeInstanceOf(ExportReadError);
  });

  it("rejects when the file is not a zip or does not exist", async () => {
    const dir = await temp();
    const file = join(dir, "not.zip");
    await writeFile(file, "plain text");
    await expect(collect(exportXmlLines(file))).rejects.toBeInstanceOf(ExportReadError);
    await expect(collect(exportXmlLines(join(dir, "missing.zip")))).rejects.toBeInstanceOf(ExportReadError);
  });
});
