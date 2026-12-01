import { SLEEP_MEASURES } from "../core/health";
import { HABITS, type Comparison, type HabitId, type SleepComparison } from "../core/sleepCompare";
import { formatCount, formatMonth, formatSleepDifference, type Unit } from "../format";

interface Props {
  comparison: SleepComparison;
  unit: Unit;
}

/** A habit's heading over its findings, from both groups' night counts. */
const HEADINGS: Record<HabitId, (a: string, b: string) => string> = {
  lifting: (a, b) => `After lifting days (${a} nights) vs. rest days (${b})`,
  late: (a, b) => `After late workouts, 8 pm or later (${a}) vs. earlier ones (${b})`,
  long: (a, b) => `After long workouts, top third (${a}) vs. short ones, bottom third (${b})`,
  steps: (a, b) => `After high-step days, top third (${a}) vs. low-step days, bottom third (${b})`,
};

/** A habit's name in the closing lines. */
const NAMES: Record<HabitId, string> = { lifting: "lifting", late: "late workouts", long: "long workouts", steps: "steps" };

/** What follows "after" when one measure of a habit had too few nights: "wrist temperature after late workouts". */
const AFTER: Record<HabitId, string> = { lifting: "lifting days", late: "late workouts", long: "long workouts", steps: "high-step days" };

const LABELS = new Map(SLEEP_MEASURES.map((m) => [m.id, m.label]));
/** A measure's name inside a sentence: "deep sleep", but "REM sleep". */
const measureName = (c: Comparison): string => {
  const label = LABELS.get(c.measure)!;
  return label.startsWith("REM") ? label : label.toLowerCase();
};

const sameNights = (x: Comparison, y: Comparison) => x.nightsA === y.nightsA && x.nightsB === y.nightsB;

/** How exercise lines up with sleep: the clear differences by habit, then what was nothing clear and what had too few nights. */
export function SleepComparisons({ comparison, unit }: Props) {
  let body;
  if (comparison.status === "needs-hevy") {
    body = <p>Sync your Hevy workouts to compare them with your sleep.</p>;
  } else {
    const byHabit = HABITS.map((habit) => ({ habit, all: comparison.comparisons.filter((c) => c.habit === habit) }));
    const nothingClear: string[] = [];
    const tooFew: string[] = [];
    for (const { habit, all } of byHabit) {
      const tested = all.filter((c) => c.outcome !== "too-few");
      const few = all.filter((c) => c.outcome === "too-few");
      if (tested.length > 0 && !tested.some((c) => c.outcome === "clear")) {
        const a = formatCount(Math.max(...tested.map((c) => c.nightsA)));
        const b = formatCount(Math.max(...tested.map((c) => c.nightsB)));
        nothingClear.push(`${NAMES[habit]} (${a} vs. ${b}${nothingClear.length === 0 ? " nights" : ""})`);
      }
      if (few.length === all.length) tooFew.push(NAMES[habit]);
      else for (const c of few) tooFew.push(`${measureName(c)} after ${AFTER[habit]}`);
    }
    body = (
      <>
        {byHabit.map(({ habit, all }) => {
          const clear = all.filter((c) => c.outcome === "clear");
          if (clear.length === 0) return null;
          const head = clear[0]!;
          return (
            <div className="sleep-compare-habit" key={habit}>
              <h4>{HEADINGS[habit](formatCount(head.nightsA), formatCount(head.nightsB))}</h4>
              <table>
                <tbody>
                  {clear.map((c) => (
                    <tr key={c.measure}>
                      <th scope="row">{LABELS.get(c.measure)}</th>
                      <td className="num">{formatSleepDifference(c.measure, c.difference!, unit)}</td>
                      <td className="sleep-compare-nights">{sameNights(c, head) ? "" : `(${formatCount(c.nightsA)} vs. ${formatCount(c.nightsB)} nights)`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })}
        {nothingClear.length > 0 && <p>Nothing clear for: {nothingClear.join(", ")}.</p>}
        {tooFew.length > 0 && <p>Too few nights for: {tooFew.join(", ")}.</p>}
        <p className="quiet">A difference shows only when it's too large to be chance. Resting heart rate is the next day's figure.</p>
      </>
    );
  }
  const since = comparison.status === "compared" ? comparison.since : null;
  return (
    <section className="box sleep-compare" aria-labelledby="sleep-compare-title">
      <div className="box-head">
        <h3 id="sleep-compare-title">How exercise lines up with your sleep</h3>
      </div>
      {since && (
        <p className="quiet">All nights since {formatMonth(since.slice(0, 7))}, each compared with nights on the same weekday in the same three months.</p>
      )}
      {body}
    </section>
  );
}
