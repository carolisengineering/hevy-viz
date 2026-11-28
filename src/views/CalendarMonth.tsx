import type { ReactNode } from "react";
import type { CalendarDay, CalendarMonth as Month } from "../core/calendar";
import { dayDotRadius, REST_DOT_RADIUS } from "../components/dayDot";
import { stepBand } from "../core/health";
import type { HealthDay } from "../core/types";
import { formatCount, formatFullDate, formatMonth } from "../format";
import { routeHref } from "../hooks/useRoute";

const WEEKDAYS = [
  ["Monday", "M"],
  ["Tuesday", "T"],
  ["Wednesday", "W"],
  ["Thursday", "T"],
  ["Friday", "F"],
  ["Saturday", "S"],
  ["Sunday", "S"],
] as const;

const plural = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`;

/** Other workouts per day, or null when the calendar shows none. */
type WorkoutsByDay = ReadonlyMap<string, number> | null | undefined;

/** A day's number and its dot: sized by working sets, faint for a rest day, none outside the window. With other workouts shown, every day gets a footer, dashed when it has one. */
function DayMark({ cell, others }: { cell: CalendarDay; others: WorkoutsByDay }) {
  const trained = cell.inWindow && cell.sessions > 0;
  return (
    <>
      <span className="day-number">{Number(cell.day.slice(8))}</span>
      <svg className="day-dot" viewBox="0 0 8 8" aria-hidden="true">
        {trained ? <circle cx="4" cy="4" r={dayDotRadius(cell.sets)} /> : cell.inWindow && <circle className="rest" cx="4" cy="4" r={REST_DOT_RADIUS} />}
      </svg>
      {others && <span className="day-foot">{cell.inWindow && others.has(cell.day) && <span className="day-dash" aria-hidden="true" />}</span>}
    </>
  );
}

/** Health data by date, or null when the calendar shows none. */
type HealthByDay = ReadonlyMap<string, HealthDay> | null | undefined;

function DayCell({ cell, selected, health, others }: { cell: CalendarDay; selected: boolean; health: HealthByDay; others: WorkoutsByDay }) {
  if (!cell.inWindow) {
    return (
      <td data-day={cell.day} className="outside">
        <DayMark cell={cell} others={others} />
      </td>
    );
  }
  const today = health?.get(cell.day);
  const workouts = others?.get(cell.day) ?? 0;
  const shade = health ? `steps-${stepBand(today?.steps)}` : undefined;
  if (cell.sessions === 0 && !today && workouts === 0) {
    return (
      <td data-day={cell.day} className={[shade, selected && "selected"].filter(Boolean).join(" ") || undefined}>
        <DayMark cell={cell} others={others} />
      </td>
    );
  }
  const load = cell.sessions === 0 ? "no sessions" : `${plural(cell.sessions, "session", "sessions")}, ${plural(cell.sets, "set", "sets")}`;
  const steps = today?.steps === undefined ? "" : `, ${plural(today.steps, "step", "steps")}`;
  const other = workouts === 0 ? "" : `, ${plural(workouts, "other workout", "other workouts")}`;
  return (
    <td data-day={cell.day} className={shade}>
      <a
        href={routeHref({ view: "calendar", day: cell.day })}
        className={selected ? "selected" : undefined}
        aria-current={selected ? "date" : undefined}
        aria-label={`${formatFullDate(cell.day)}: ${load}${steps}${other}`}
      >
        <DayMark cell={cell} others={others} />
      </a>
    </td>
  );
}

interface MonthProps {
  month: Month;
  selected: string | null;
  /** The day panel, on narrow screens. */
  after?: ReactNode;
  health?: HealthByDay;
  /** Day → count of its own (non-Hevy) workouts. */
  otherWorkouts?: WorkoutsByDay;
}

/** One month as a Monday-first table, then `after`. With `health`, days are shaded by steps and Health-only days are links too; with `otherWorkouts`, a dash marks a day with another workout. */
export function CalendarMonth({ month, selected, after, health, otherWorkouts }: MonthProps) {
  return (
    <div className="calendar-month-block">
      <table className="calendar-month">
        <caption>
          {formatMonth(month.month)} · {plural(month.sessions, "session", "sessions")}
        </caption>
        <thead>
          <tr>
            {WEEKDAYS.map(([name, letter]) => (
              <th key={name} scope="col" abbr={name}>
                {letter}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {month.weeks.map((week) => (
            <tr key={week.find((c) => c != null)!.day}>
              {week.map((cell, i) => (cell ? <DayCell key={cell.day} cell={cell} selected={cell.day === selected} health={health} others={otherWorkouts} /> : <td key={`pad-${i}`} />))}
            </tr>
          ))}
        </tbody>
      </table>
      {after}
    </div>
  );
}
