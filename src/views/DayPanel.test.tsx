import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { dayEntries } from "../core/calendar";
import { dataset, template, workout } from "../core/testkit";
import { buildTraining } from "../core/training";
import type { HealthDay, HealthWorkout } from "../core/types";
import { DayPanel } from "./DayPanel";

const lifts = ["bench", "squat", "row", "ohp", "deadlift", "curl"];
const data = dataset(
  [
    {
      ...workout(
        "a",
        "2026-11-03",
        lifts.map((id) => [id, [{ weight_kg: 50, reps: 5 }]]),
      ),
      start_time: "2026-11-03T15:00:00Z",
      end_time: "2026-11-03T16:00:00Z",
    },
  ],
  lifts.map((id) => template(id, "weight_reps", "chest")),
);
const training = buildTraining(data, "UTC");
const render = (day: string, totals?: HealthDay) =>
  renderToStaticMarkup(<DayPanel day={day} entries={dayEntries(training, day, "UTC")} unit="kg" timeZone="UTC" totals={totals} />);
const html = render("2026-11-03");

describe("DayPanel", () => {
  it("heads the panel with the full date", () => {
    expect(html).toMatch(/<section[^>]*aria-labelledby="day-panel-title"/);
    expect(html).toMatch(/<h3 id="day-panel-title"[^>]*>Tue, Nov 3, 2026<\/h3>/);
  });

  it("lists each workout with its time and length", () => {
    expect(html).toContain("Workout a");
    expect(html).toContain("3:00 PM · 1 h");
  });

  it("lists every exercise's top set", () => {
    for (const id of lifts) expect(html).toContain(`href="#/exercises/${id}"`);
    expect(html).toContain("50 × 5");
    // A first-ever session is an all-time record.
    expect(html).toContain('aria-label="All-time record"');
  });

  it("says rest day", () => {
    expect(render("2026-11-04")).toContain("Rest day.");
  });
});

describe("DayPanel with Health totals", () => {
  it("puts the day's totals above its workouts", () => {
    const withTotals = render("2026-11-03", { date: "2026-11-03", steps: 9300, sleep_min: 440 });
    const line = '<p class="day-totals">9,300 steps · 7h20 sleep</p>';
    expect(withTotals).toContain(line);
    expect(withTotals.indexOf(line)).toBeLessThan(withTotals.indexOf("<article"));
  });

  it("has no totals line without totals", () => {
    expect(html).not.toContain("day-totals");
    expect(render("2026-11-03", { date: "2026-11-03" })).not.toContain("day-totals");
  });

  it("shows a rest day's totals and says rest day", () => {
    const rest = render("2026-11-04", { date: "2026-11-04", steps: 14000 });
    expect(rest).toContain('<p class="day-totals">14,000 steps</p>');
    expect(rest).toContain("Rest day.");
  });
});

describe("DayPanel with health workouts", () => {
  const walk: HealthWorkout = {
    type: "Walking",
    app: "Apple Watch",
    start: "2026-11-03T08:00:00.000Z",
    end: "2026-11-03T08:42:00.000Z",
    minutes: 42,
    distance_km: 3.38,
    steps: 4600,
    kcal: 190,
  };
  const withWorkouts = (day: string, healthWorkouts: HealthWorkout[], sessionKcal?: ReadonlyMap<string, number>) =>
    renderToStaticMarkup(
      <DayPanel day={day} entries={dayEntries(training, day, "UTC")} unit="kg" timeZone="UTC" healthWorkouts={healthWorkouts} sessionKcal={sessionKcal} />,
    );

  it("lists a walk before a later Hevy session, with its detail and app", () => {
    const panel = withWorkouts("2026-11-03", [walk]);
    expect(panel).toContain('<article class="day-workout day-health"><h4>Walk</h4>');
    expect(panel).toContain("8:00 AM · 42 min · 3.4 km · about 4,600 steps · 190 kcal");
    expect(panel).toContain('<p class="quiet">Apple Watch</p>');
    expect(panel.indexOf("Walk")).toBeLessThan(panel.indexOf("Workout a"));
  });

  it("orders a Hevy session before a later health workout", () => {
    const evening = { ...walk, start: "2026-11-03T19:00:00.000Z", end: "2026-11-03T19:42:00.000Z" };
    const panel = withWorkouts("2026-11-03", [evening]);
    expect(panel.indexOf("Workout a")).toBeLessThan(panel.indexOf("<h4>Walk</h4>"));
  });

  it("adds the Watch's calories to a matched session", () => {
    expect(withWorkouts("2026-11-03", [], new Map([["a", 310]]))).toContain("3:00 PM · 1 h · 310 kcal");
    expect(withWorkouts("2026-11-03", [])).not.toContain("kcal");
  });

  it("lists a walk-only day instead of saying rest day", () => {
    const panel = withWorkouts("2026-11-04", [{ ...walk, start: "2026-11-04T08:00:00.000Z", end: "2026-11-04T08:42:00.000Z" }]);
    expect(panel).toContain("<h4>Walk</h4>");
    expect(panel).not.toContain("Rest day.");
  });

  it("marks Lose It! entries as logged", () => {
    const yoga: HealthWorkout = { type: "Yoga", app: "Lose It!", start: "2026-11-04T08:00:00.000Z", end: "2026-11-04T09:00:00.000Z", minutes: 60, kcal: 120 };
    expect(withWorkouts("2026-11-04", [yoga])).toContain("logged in Lose It!");
  });
});
