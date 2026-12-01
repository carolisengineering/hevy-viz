import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SLEEP_MEASURES } from "../core/health";
import { HABITS, type Comparison, type HabitId, type SleepComparison } from "../core/sleepCompare";
import { SleepComparisons } from "./SleepComparisons";

/** Every habit against every measure, all not clear with 40 vs. 41 nights, then `changes` applied. */
function comparisons(changes: Partial<Comparison>[] = []): Comparison[] {
  const all = HABITS.flatMap((habit) =>
    SLEEP_MEASURES.map((m): Comparison => ({ habit, measure: m.id, outcome: "not-clear", difference: 0.5, nightsA: 40, nightsB: 41 })),
  );
  for (const change of changes) {
    const c = all.find((x) => x.habit === change.habit && x.measure === change.measure)!;
    Object.assign(c, change);
  }
  return all;
}

const allTooFew = (habit: HabitId): Partial<Comparison>[] => SLEEP_MEASURES.map((m) => ({ habit, measure: m.id, outcome: "too-few" as const, nightsA: 3 }));

const text = (comparison: SleepComparison) =>
  renderToStaticMarkup(<SleepComparisons comparison={comparison} unit="lb" />)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/&#x27;/g, "'");

describe("SleepComparisons", () => {
  it("heads a habit's findings with its night counts", () => {
    const out = text({
      status: "compared",
      since: "2024-01-02",
      comparisons: comparisons([{ habit: "lifting", measure: "deep", outcome: "clear", difference: 9.2, nightsA: 120, nightsB: 60 }]),
    });
    expect(out).toContain("How exercise lines up with your sleep");
    expect(out).toContain("All nights since January 2024, each compared with nights on the same weekday in the same three months.");
    expect(out).toContain("After lifting days (120 nights) vs. rest days (60)");
    expect(out).toContain("Deep sleep +9 min");
    expect(out).toContain("A difference shows only when it's too large to be chance. Resting heart rate is the next day's figure.");
  });

  it("adds counts to a finding whose nights differ from the heading's", () => {
    const out = text({
      status: "compared",
      since: "2024-01-02",
      comparisons: comparisons([
        { habit: "lifting", measure: "deep", outcome: "clear", difference: 9, nightsA: 120, nightsB: 60 },
        { habit: "lifting", measure: "temperature", outcome: "clear", difference: 0.2, nightsA: 118, nightsB: 58 },
      ]),
    });
    expect(out).toContain("Wrist temperature +0.4 °F (118 vs. 58 nights)");
    expect(out).not.toContain("Deep sleep +9 min (");
  });

  it("lists habits with nothing clear, with their nights", () => {
    const changes: Partial<Comparison>[] = [
      { habit: "lifting", measure: "deep", outcome: "clear", difference: 9, nightsA: 120, nightsB: 60 },
      { habit: "steps", measure: "asleep", nightsA: 90, nightsB: 88 },
      ...allTooFew("late"),
    ];
    expect(text({ status: "compared", since: "2024-01-02", comparisons: comparisons(changes) })).toContain(
      "Nothing clear for: long workouts (40 vs. 41 nights), steps (90 vs. 88).",
    );
  });

  it("names a habit with too few nights for every measure", () => {
    const out = text({ status: "compared", since: "2024-01-02", comparisons: comparisons(allTooFew("late")) });
    expect(out).toContain("Too few nights for: late workouts.");
    expect(out).not.toMatch(/Nothing clear for:[^.]*late workouts/);
  });

  it("names a single measure with too few nights", () => {
    const out = text({ status: "compared", since: "2024-01-02", comparisons: comparisons([{ habit: "late", measure: "temperature", outcome: "too-few" }]) });
    expect(out).toContain("Too few nights for: wrist temperature after late workouts.");
  });

  it("asks for Hevy data beside a real export", () => {
    const out = text({ status: "needs-hevy" });
    expect(out).toContain("Sync your Hevy workouts to compare them with your sleep.");
    expect(out).not.toContain("After ");
  });

  it("leaves out the period when there are no nights", () => {
    expect(text({ status: "compared", since: null, comparisons: comparisons() })).not.toContain("All nights since");
  });
});
