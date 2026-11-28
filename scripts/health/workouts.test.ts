import { describe, expect, it } from "vitest";
import { WorkoutReader, toInstant, workoutKilometers } from "./workouts.ts";

const WATCH = `device="&lt;&lt;HKDevice: 0x1&gt;, name:Apple Watch, manufacturer:Apple Inc., model:Watch, hardware:Watch6,1&gt;"`;
const dates = `startDate="2025-03-04 09:00:00 -0600" endDate="2025-03-04 09:42:00 -0600"`;
const open = (type: string, source: string, extra = "") =>
  `<Workout workoutActivityType="HKWorkoutActivityType${type}" duration="42" durationUnit="min" sourceName="${source}" sourceVersion="1" ${extra} creationDate="2025-03-04 09:43:00 -0600" ${dates}>`;
const stat = (type: string, sum: string, unit: string) =>
  `<WorkoutStatistics type="HKQuantityTypeIdentifier${type}" ${dates} sum="${sum}" unit="${unit}"/>`;

function read(...lines: string[]) {
  const reader = new WorkoutReader();
  const taken = lines.map((l) => reader.line(`  ${l}`));
  return { reader, taken, workouts: reader.workouts() };
}

describe("WorkoutReader", () => {
  it("reads a Watch walk with calories and miles, saving the app name only", () => {
    const { workouts } = read(
      open("Walking", "Test Person’s Apple Watch", WATCH),
      `<MetadataEntry key="HKIndoorWorkout" value="0"/>`,
      stat("ActiveEnergyBurned", "190.4", "Cal"),
      stat("DistanceWalkingRunning", "1.3", "mi"),
      stat("HeartRate", "", "count/min").replace('sum=""', 'average="110" minimum="90" maximum="130"'),
      `</Workout>`,
    );
    expect(workouts).toEqual([
      {
        type: "Walking",
        app: "Apple Watch",
        start: "2025-03-04T15:00:00.000Z",
        end: "2025-03-04T15:42:00.000Z",
        minutes: 42,
        kcal: 190,
        distance_km: 2.09,
      },
    ]);
    expect(JSON.stringify(workouts)).not.toContain("Test Person");
  });

  it("saves a Watch named with a non-breaking space as 'Apple Watch', without the person's name", () => {
    const { workouts } = read(open("Yoga", "Test Person’s Apple\u00a0Watch", WATCH), `</Workout>`);
    expect(workouts[0]!.app).toBe("Apple Watch");
    expect(JSON.stringify(workouts)).not.toContain("Test Person");
  });

  it("keeps an app's name when the app recorded on a Watch", () => {
    expect(read(open("Walking", "Gentler Streak", WATCH), `</Workout>`).workouts[0]!.app).toBe("Gentler Streak");
  });

  it("names a workout from a known device by the device's kind, whatever the device is called", () => {
    const reader = new WorkoutReader();
    for (const line of [open("Yoga", "Apple Watch de Test Person"), `</Workout>`, open("Walking", "Gentler Streak", WATCH), `</Workout>`]) reader.line(line);
    const workouts = reader.workouts(undefined, new Map([["Apple Watch de Test Person", "Apple Watch"]]));
    expect(workouts.map((w) => w.app)).toEqual(["Apple Watch", "Gentler Streak"]);
    expect(JSON.stringify(workouts)).not.toContain("Test Person");
  });

  it("drops Hevy's copies", () => {
    expect(read(open("TraditionalStrengthTraining", "Hevy"), stat("ActiveEnergyBurned", "300", "kcal"), `</Workout>`).workouts).toEqual([]);
  });

  it("reads a self-closing tag's totals", () => {
    const tag = open("Yoga", "Lose It!", 'totalEnergyBurned="85" totalEnergyBurnedUnit="kcal"').replace(/>$/, "/>");
    const { workouts } = read(tag);
    expect(workouts).toEqual([expect.objectContaining({ type: "Yoga", app: "Lose It!", kcal: 85 })]);
    expect(workouts[0]).not.toHaveProperty("distance_km");
  });

  it("converts swimming meters and yards to km", () => {
    const swim = (sum: string, unit: string) => read(open("Swimming", "Fitness"), stat("DistanceSwimming", sum, unit), `</Workout>`).workouts[0];
    expect(swim("750", "m")!.distance_km).toBe(0.75);
    expect(swim("820", "yd")!.distance_km).toBe(0.75);
  });

  it("leaves out kcal and distance when the workout has neither", () => {
    const w = read(open("Walking", "Strava"), `</Workout>`).workouts[0]!;
    expect(w).not.toHaveProperty("kcal");
    expect(w).not.toHaveProperty("distance_km");
    expect(w).not.toHaveProperty("steps");
  });

  it("leaves out a distance in an unknown unit without throwing", () => {
    const w = read(open("Walking", "Strava"), stat("DistanceWalkingRunning", "3", "furlong"), `</Workout>`).workouts[0]!;
    expect(w).not.toHaveProperty("distance_km");
  });

  it("falls back to the tag's distance when there are no statistics", () => {
    const w = read(open("Running", "Strava", 'totalDistance="5" totalDistanceUnit="km"'), `</Workout>`).workouts[0]!;
    expect(w.distance_km).toBe(5);
  });

  it("ignores statistics inside a WorkoutActivity, so a workout's figures are counted once", () => {
    const w = read(
      open("Walking", "Fitness"),
      `<WorkoutActivity uuid="u" ${dates}>`,
      stat("ActiveEnergyBurned", "50", "kcal"),
      `</WorkoutActivity>`,
      stat("ActiveEnergyBurned", "190", "kcal"),
      `</Workout>`,
    ).workouts[0]!;
    expect(w.kcal).toBe(190);
  });

  it("consumes every line inside a workout and nothing outside it", () => {
    const { taken } = read(
      `<Record type="HKQuantityTypeIdentifierStepCount" value="1"/>`,
      open("Walking", "Strava"),
      `<WorkoutEvent type="HKWorkoutEventTypePause" date="2025-03-04 09:10:00 -0600"/>`,
      `<WorkoutRoute sourceName="Strava" ${dates}>`,
      `<FileReference path="/workout-routes/route.gpx"/>`,
      `</WorkoutRoute>`,
      `</Workout>`,
      `<ActivitySummary dateComponents="2025-03-04"/>`,
    );
    expect(taken).toEqual([false, true, true, true, true, true, true, false]);
  });

  it("reads a duration in seconds or hours, and falls back to end minus start", () => {
    const minutes = (extra: string) =>
      read(open("Walking", "Strava").replace('duration="42" durationUnit="min"', extra), `</Workout>`).workouts[0]!.minutes;
    expect(minutes('duration="2530" durationUnit="s"')).toBe(42.2);
    expect(minutes('duration="0.5" durationUnit="hr"')).toBe(30);
    expect(minutes("")).toBe(42);
  });

  it("sorts workouts by start", () => {
    const later = open("Walking", "Strava").replaceAll("09:", "11:");
    expect(read(later, `</Workout>`, open("Yoga", "Strava"), `</Workout>`).workouts.map((w) => w.type)).toEqual(["Yoga", "Walking"]);
  });

  it("throws on a malformed workout date", () => {
    const reader = new WorkoutReader();
    expect(() => reader.line(open("Walking", "Strava").replace("2025-03-04 09:00:00 -0600", "yesterday"))).toThrow(/Workout.*date/);
  });
});

describe("workoutKilometers", () => {
  it("converts km, mi, m and yd, and refuses anything else", () => {
    expect(workoutKilometers(2, "km")).toBe(2);
    expect(workoutKilometers(1, "mi")).toBeCloseTo(1.609344);
    expect(workoutKilometers(500, "m")).toBe(0.5);
    expect(workoutKilometers(1000, "yd")).toBeCloseTo(0.9144);
    expect(workoutKilometers(1, "ft")).toBeUndefined();
  });
});

describe("toInstant", () => {
  it("reads the offset", () => {
    expect(toInstant("2025-03-04 09:00:00 -0600")).toBe("2025-03-04T15:00:00.000Z");
    expect(toInstant("2025-03-04 01:30:00 +0530")).toBe("2025-03-03T20:00:00.000Z");
  });
});
