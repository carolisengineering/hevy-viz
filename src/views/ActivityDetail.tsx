import { useLayoutEffect, useMemo, useState } from "react";
import "./Activity.css";
import { ActivityChart } from "../charts/ActivityChart";
import { ActivityMonthTable } from "../components/ActivityMonthTable";
import { ActivityTable } from "../components/ActivityTable";
import { BackArrow } from "../components/ink";
import {
  activityDays,
  ACTIVITY_MEASURES,
  firstDayOf,
  healthEndDay,
  healthWindow,
  monthlyAverages,
  trainingBesideHealth,
  yearlyAverages,
  yearlyChange,
  type ActivityMeasureId,
} from "../core/health";
import { TIME_ZONE } from "../hooks/useTraining";
import type { DateRange } from "../core/ranges";
import type { Training } from "../core/training";
import { formatMonth, healthFormat, type Unit } from "../format";
import type { HealthState } from "../hooks/useHealth";
import { routeHref } from "../hooks/useRoute";

interface Props {
  training: Training;
  health: HealthState;
  measure: ActivityMeasureId;
  range: DateRange;
  unit: Unit;
  /** Whether the Hevy data is the sample, whose end day says nothing about a real health export. */
  hevyIsSample: boolean;
  /** Switches the range to all time, from the empty state. */
  onShowAll: () => void;
}

const BackLink = () => (
  <a className="back" href={routeHref({ view: "activity" })}>
    <BackArrow /> Activity
  </a>
);

/** One measure's page: its monthly averages over the range, a mark per year, and a table of the years. */
export function ActivityDetail({ training, health, measure, range, unit, hevyIsSample, onShowAll }: Props) {
  const [showTable, setShowTable] = useState(false);
  // A detail page opens at its top, not at the list's scroll position.
  useLayoutEffect(() => window.scrollTo(0, 0), [measure]);
  const healthDays = health.status === "ready" ? health.data.days : undefined;
  const days = useMemo(() => (health.status === "ready" ? activityDays(health.data, training, TIME_ZONE) : undefined), [health, training]);
  const endDay = health.status === "ready" ? healthEndDay(training.endDay, health.data, hevyIsSample) : "";
  // All time starts at the first Health day, as on the tab.
  const w = useMemo(() => healthDays && healthWindow(range, endDay, healthDays), [healthDays, range, endDay]);
  const months = useMemo(() => (days && w ? monthlyAverages(days, measure, w) : []), [days, w, measure]);
  const years = useMemo(() => (days && w ? yearlyAverages(days, measure, w) : []), [days, w, measure]);
  const format = useMemo(() => healthFormat(measure, unit), [measure, unit]);
  const changes = useMemo(() => (measure === "weight" && days && w ? yearlyChange(days, measure, w) : undefined), [days, w, measure]);
  const info = ACTIVITY_MEASURES.find((m) => m.id === measure)!;
  // Sample workouts never sit beside a real export, so that page has nothing to show in any range.
  const trainingHidden = measure === "training" && health.status === "ready" && !trainingBesideHealth(training.data.source, health.data.source);

  let body;
  if (health.status === "loading") {
    body = <p className="quiet">Loading…</p>;
  } else if (health.status === "error") {
    body = <p className="notice">{health.message}</p>;
  } else if (health.status === "none") {
    body = <p>No Apple Health data yet.</p>;
  } else if (trainingHidden) {
    body = <p>No Hevy workouts to show beside this export.</p>;
  } else if (months.length === 0) {
    body = (
      <div className="empty-state">
        <p>No data in this range.</p>
        {range.id !== "all" && (
          <button className="link" onClick={onShowAll}>
            Show all time
          </button>
        )}
      </div>
    );
  } else {
    body = showTable ? (
      <ActivityMonthTable months={months} measure={info} unit={unit} />
    ) : (
      <ActivityChart months={months} years={years} format={format} label={info.label} />
    );
  }

  // A measure that starts with the Watch, or with the first Hevy workout, says when; the chart simply starts at the first month with data.
  const first = days ? firstDayOf(days, measure) : null;
  const startsInWindow = first != null && w != null && w.from < first;
  const startLine =
    startsInWindow && info.startNote === "before your Watch"
      ? `Apple Watch data starts ${formatMonth(first.slice(0, 7))}`
      : startsInWindow && info.startNote === "before your first workout"
        ? `Hevy workouts start ${formatMonth(first.slice(0, 7))}`
        : null;
  const subtitle = measure === "training" ? "Days a week" : measure === "weight" || measure === "heart-rate" ? "Averages" : "Daily averages";
  const help = measure === "training" ? "Training days per week, by month" : "Average over days with data, by month";

  return (
    <section className="activity-detail" aria-labelledby="activity-detail-title">
      <BackLink />
      <div className="view-head">
        <h2 id="activity-detail-title" className="display">
          {info.label}
        </h2>
        <p className="quiet">{subtitle}, by month and by year</p>
      </div>
      {startLine && <p className="activity-asof">{startLine}</p>}
      <div className="box chart-box">
        <div className="box-head">
          <h3>Month by month</h3>
          {months.length > 0 && (
            <button type="button" className="link" onClick={() => setShowTable((v) => !v)}>
              {showTable ? "Show chart" : "Show table"}
            </button>
          )}
        </div>
        <p className="quiet small">
          {showTable
            ? `${help}, newest first.`
            : `${help}. A raspberry mark shows each year's average; a month with no data leaves a break.`}
        </p>
        {body}
      </div>
      {months.length > 0 && (
        <div className="box">
          <div className="box-head">
            <h3>Year by year</h3>
          </div>
          <ActivityTable years={years} measure={info} unit={unit} changes={changes} />
        </div>
      )}
    </section>
  );
}
