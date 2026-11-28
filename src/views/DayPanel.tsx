import { Star } from "../components/ink";
import { workoutMinutes } from "../core/consistency";
import type { LatestEntry } from "../core/training";
import { workoutName } from "../core/healthWorkouts";
import type { HealthDay, HealthWorkout } from "../core/types";
import { formatClock, formatDayTotals, formatFullDate, formatHealth, formatMinutes, formatPointSet, formatWorkoutDetail, workoutAppText, type Unit } from "../format";
import { routeHref } from "../hooks/useRoute";

interface Props {
  day: string;
  /** The day's workouts, oldest first. */
  entries: LatestEntry[];
  unit: Unit;
  timeZone: string;
  /** The day's Apple Health figures, when the calendar shows them. */
  totals?: HealthDay;
  /** The day's own workouts from Apple Health (not recordings of a Hevy session). */
  healthWorkouts?: readonly HealthWorkout[];
  /** Hevy workout id → calories the Watch recorded during it. */
  sessionKcal?: ReadonlyMap<string, number>;
}

/** A picked day's Health totals, then its workouts, Hevy and Apple Health together, oldest first. A Hevy workout shows its title, start, length and every exercise's top set; a Health workout its name, figures and app. */
export function DayPanel({ day, entries, unit, timeZone, totals, healthWorkouts = [], sessionKcal }: Props) {
  const totalsLine = totals ? formatDayTotals(totals, unit) : "";
  const items = [
    ...entries.map((entry) => ({ start: Date.parse(entry.workout.start_time), node: <HevyWorkout key={entry.workout.id} entry={entry} {...{ unit, timeZone, sessionKcal }} /> })),
    ...healthWorkouts.map((w, i) => ({
      start: Date.parse(w.start),
      node: (
        <article key={`health-${i}`} className="day-workout day-health">
          <h4>{workoutName(w.type)}</h4>
          <p className="quiet">{formatWorkoutDetail(w, unit, timeZone)}</p>
          <p className="quiet">{workoutAppText(w.app)}</p>
        </article>
      ),
    })),
  ].sort((a, b) => a.start - b.start);
  return (
    <section className="box day-panel" aria-labelledby="day-panel-title">
      <div className="box-head">
        <h3 id="day-panel-title">{formatFullDate(day)}</h3>
      </div>
      {totalsLine && <p className="day-totals">{totalsLine}</p>}
      {items.length === 0 ? <p className="quiet">Rest day.</p> : items.map((item) => item.node)}
    </section>
  );
}

function HevyWorkout({ entry: { workout, sets }, unit, timeZone, sessionKcal }: { entry: LatestEntry; unit: Unit; timeZone: string; sessionKcal?: ReadonlyMap<string, number> }) {
  const minutes = workoutMinutes(workout);
  const kcal = sessionKcal?.get(workout.id);
  return (
    <article className="day-workout">
      <h4>{workout.title}</h4>
      <p className="quiet">
        {formatClock(workout.start_time, timeZone)}
        {minutes != null && ` · ${formatMinutes(minutes)}`}
        {kcal !== undefined && ` · ${formatHealth("calories", kcal, unit)}`}
      </p>
      <ul>
        {/* Hevy lets a workout list the same exercise twice, so the id alone isn't a unique key. */}
        {sets.map(({ exercise, top, record }, i) => (
          <li key={`${exercise.templateId}-${i}`}>
            <a href={routeHref({ view: "exercises", exerciseId: exercise.templateId })}>{exercise.title}</a>{" "}
            <span className="day-set">{formatPointSet(top, exercise.type, unit)}</span>
            {record && <Star size={15} title="All-time record" />}
          </li>
        ))}
      </ul>
    </article>
  );
}
