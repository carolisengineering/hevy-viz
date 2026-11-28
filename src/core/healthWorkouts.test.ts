import { describe, expect, it } from "vitest";
import sampleHealthJson from "../../public/data/sample-health.json";
import sampleHevyJson from "../../public/data/sample.json";
import { matchHealthWorkouts, workoutName } from "./healthWorkouts";
import { workout } from "./testkit";
import type { HealthDataset, HealthWorkout, HevyDataset, HevyWorkout } from "./types";

const UTC = "UTC";
const LA = "America/Los_Angeles";

const session = (id: string, start: string, end: string): HevyWorkout => ({ ...workout(id, start.slice(0, 10), []), start_time: start, end_time: end });
const recording = (start: string, end: string, extra: Partial<HealthWorkout> = {}): HealthWorkout => ({
  type: "FunctionalStrengthTraining",
  app: "Apple Watch",
  start,
  end,
  minutes: (Date.parse(end) - Date.parse(start)) / 60_000,
  ...extra,
});
const at = (time: string) => `2025-03-04T${time}Z`;
const listed = (m: ReturnType<typeof matchHealthWorkouts>) => [...m.ownByDay.values()].flat();

describe("matchHealthWorkouts", () => {
  const lift = session("h1", at("18:00:00.000"), at("19:00:00.000"));

  it("hides a recording that covers exactly half of the shorter, and gives its kcal", () => {
    const rec = recording(at("18:30:00.000"), at("19:30:00.000"), { kcal: 250 });
    const m = matchHealthWorkouts([rec], [lift], UTC);
    expect(listed(m)).toEqual([]);
    expect(m.sessionKcal.get("h1")).toBe(250);
  });

  it("lists a recording that covers just under half", () => {
    const rec = recording(at("18:30:06.000"), at("19:30:06.000"), { kcal: 250 });
    const m = matchHealthWorkouts([rec], [lift], UTC);
    expect(listed(m)).toEqual([rec]);
    expect(m.sessionKcal.size).toBe(0);
  });

  it("takes kcal from the recording that overlaps most when a session has two", () => {
    const main = recording(at("18:01:00.000"), at("18:59:00.000"), { kcal: 100 });
    const recovery = recording(at("18:50:00.000"), at("19:00:00.000"), { type: "PreparationAndRecovery", kcal: 20 });
    const m = matchHealthWorkouts([recovery, main], [lift], UTC);
    expect(m.sessionKcal.get("h1")).toBe(100);
    expect(listed(m)).toEqual([]);
  });

  it("splits one recording's kcal across the sessions it covers, by time", () => {
    // 20 min with the first session, 55 with the second (owner's choice A, 2026-11-28).
    const morning = session("am", at("09:00:00.000"), at("09:40:00.000"));
    const later = session("pm", at("09:45:00.000"), at("10:45:00.000"));
    const rec = recording(at("09:20:00.000"), at("10:40:00.000"), { kcal: 300 });
    const m = matchHealthWorkouts([rec], [later, morning], UTC);
    expect(m.sessionKcal.get("am")).toBe(80);
    expect(m.sessionKcal.get("pm")).toBe(220);
    expect(listed(m)).toEqual([]);
  });

  it("splits a recording over three back-to-back sessions", () => {
    const blocks = [
      session("a", at("18:00:00.000"), at("18:30:00.000")),
      session("b", at("18:31:00.000"), at("18:51:00.000")),
      session("c", at("18:52:00.000"), at("19:02:00.000")),
    ];
    const rec = recording(at("17:58:00.000"), at("19:04:00.000"), { kcal: 600 });
    const m = matchHealthWorkouts([rec], blocks, UTC);
    expect([m.sessionKcal.get("a"), m.sessionKcal.get("b"), m.sessionKcal.get("c")]).toEqual([300, 200, 100]);
  });

  it("leaves out a session too little covered by the recording", () => {
    const lifting = session("lift", at("18:00:00.000"), at("19:00:00.000"));
    const cardio = session("cardio", at("19:00:00.000"), at("19:20:00.000"));
    const rec = recording(at("18:00:00.000"), at("19:05:00.000"), { kcal: 390 }); // 5 of cardio's 20 min
    const m = matchHealthWorkouts([rec], [lifting, cardio], UTC);
    expect(m.sessionKcal.get("lift")).toBe(390);
    expect(m.sessionKcal.has("cardio")).toBe(false);
  });

  it("hides a matched recording without kcal and gives nothing", () => {
    const m = matchHealthWorkouts([recording(at("18:00:00.000"), at("19:00:00.000"))], [lift], UTC);
    expect(listed(m)).toEqual([]);
    expect(m.sessionKcal.size).toBe(0);
  });

  it("hides Lose It! strength on a Hevy day, and lists it on another day", () => {
    const strength = (day: string) =>
      recording(`${day}T08:00:00.000Z`, `${day}T08:45:00.000Z`, { type: "TraditionalStrengthTraining", app: "Lose It!", kcal: 200 });
    const m = matchHealthWorkouts([strength("2025-03-04"), strength("2025-03-05")], [lift], UTC);
    expect(m.ownByDay.has("2025-03-04")).toBe(false);
    expect(m.ownByDay.get("2025-03-05")).toEqual([strength("2025-03-05")]);
    expect(m.sessionKcal.size).toBe(0);
  });

  it("lists Lose It! yoga on a Hevy day", () => {
    const yoga = recording(at("08:00:00.000"), at("08:45:00.000"), { type: "Yoga", app: "Lose It!" });
    expect(matchHealthWorkouts([yoga], [lift], UTC).ownByDay.get("2025-03-04")).toEqual([yoga]);
  });

  it("matches across midnight by instants, and files a walk under the day it starts in the viewer's zone", () => {
    // 23:30–00:40 Pacific on Mar 4–5 is 07:30–08:40 UTC on Mar 5.
    const late = session("late", "2025-03-05T07:30:00.000Z", "2025-03-05T08:40:00.000Z");
    const rec = recording("2025-03-05T07:35:00.000Z", "2025-03-05T08:35:00.000Z", { kcal: 210 });
    const walk = recording("2025-03-06T07:50:00.000Z", "2025-03-06T08:20:00.000Z", { type: "Walking" });
    const m = matchHealthWorkouts([rec, walk], [late], LA);
    expect(m.sessionKcal.get("late")).toBe(210);
    expect([...m.ownByDay.keys()]).toEqual(["2025-03-05"]);
    expect(m.ownByDay.get("2025-03-05")).toEqual([walk]);
  });

  it("lists a day's own workouts oldest first", () => {
    const walk = recording(at("07:00:00.000"), at("07:30:00.000"), { type: "Walking" });
    const yoga = recording(at("12:00:00.000"), at("12:30:00.000"), { type: "Yoga" });
    expect(matchHealthWorkouts([yoga, walk], [], UTC).ownByDay.get("2025-03-04")).toEqual([walk, yoga]);
  });

  it("is empty with no health workouts", () => {
    const m = matchHealthWorkouts([], [lift], UTC);
    expect(m.sessionKcal.size).toBe(0);
    expect(m.ownByDay.size).toBe(0);
  });
});

describe("workoutName", () => {
  it("names known types plainly and others 'Workout'", () => {
    expect(workoutName("Walking")).toBe("Walk");
    expect(workoutName("HighIntensityIntervalTraining")).toBe("High-intensity intervals");
    expect(workoutName("PreparationAndRecovery")).toBe("Recovery");
    expect(workoutName("Curling")).toBe("Workout");
  });
});

describe("the sample's workouts", () => {
  const health = sampleHealthJson as HealthDataset;
  const hevy = sampleHevyJson as HevyDataset;
  const workouts = health.workouts ?? [];
  const m = matchHealthWorkouts(workouts, hevy.workouts, UTC);
  const listedSet = new Set(listed(m));

  it("has walks, yoga, swims and session recordings", () => {
    expect(new Set(workouts.map((w) => w.type))).toEqual(new Set(["Walking", "Yoga", "Swimming", "FunctionalStrengthTraining"]));
  });

  it("hides every recording and lists everything else", () => {
    for (const w of workouts) expect(listedSet.has(w)).toBe(w.type !== "FunctionalStrengthTraining");
  });

  it("gives kcal to every sample session from the Watch start", () => {
    const fromWatch = hevy.workouts.filter((h) => h.start_time >= "2025-06-02");
    expect(fromWatch.length).toBeGreaterThan(100);
    for (const h of fromWatch) expect(m.sessionKcal.has(h.id)).toBe(true);
    expect(hevy.workouts.filter((h) => m.sessionKcal.has(h.id))).toHaveLength(fromWatch.length);
  });
});
