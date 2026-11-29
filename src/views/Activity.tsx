import "./Activity.css";
import { useMemo } from "react";
import { ActivityAxis } from "../components/ActivityAxis";
import { ActivityRow } from "../components/ActivityRow";
import { StretchCard } from "../components/StretchCard";
import { toLocalDay } from "../core/dates";
import { activityDays, ACTIVITY_MEASURES, healthEndDay, healthWindow, recentStretch, trainingBesideHealth } from "../core/health";
import type { DateRange } from "../core/ranges";
import type { Training } from "../core/training";
import type { HealthDataset } from "../core/types";
import { formatDate, type Unit } from "../format";
import type { HealthState } from "../hooks/useHealth";
import { TIME_ZONE } from "../hooks/useTraining";

interface Props {
  training: Training;
  health: HealthState;
  range: DateRange;
  unit: Unit;
  /** Whether the Hevy data is the sample, whose end day says nothing about a real health export. */
  hevyIsSample: boolean;
}

/**
 * The viewer's year: today's, or the sample's own for the demo, whose dates are a fixed snapshot.
 * A real Hevy dataset already ends today; the Hevy sample beside a real export does not.
 */
function currentYear(training: Training, healthSource: HealthDataset["source"]): string {
  const today = healthSource === "sample" ? training.endDay : toLocalDay(new Date().toISOString(), TIME_ZONE);
  return today.slice(0, 4);
}

/** Training days from Hevy and seven measures from Apple Health, each a row of monthly averages on one shared timeline. */
export function Activity({ training, health, range, unit, hevyIsSample }: Props) {
  // The card ignores the range picker, so it doesn't recompute when the range changes.
  const stretch = useMemo(() => (health.status === "ready" ? recentStretch(health.data, training, TIME_ZONE) : null), [health, training]);
  const days = useMemo(() => (health.status === "ready" ? activityDays(health.data, training, TIME_ZONE) : null), [health, training]);
  let body;
  if (health.status === "loading") {
    body = <p className="quiet">Loading…</p>;
  } else if (health.status === "error") {
    body = <p className="notice">{health.message}</p>;
  } else if (health.status === "none") {
    body = (
      <div className="activity-empty">
        <p>No Apple Health data yet.</p>
        <p className="quiet">
          On your iPhone, open Health, tap your profile, then Export All Health Data, and send the zip to this computer. Then run{" "}
          <code>npm run health -- &lt;path to export.zip&gt;</code>.
        </p>
      </div>
    );
  } else {
    const { data } = health;
    // All time starts at the first Health day; workouts before it are on the Hevy tabs.
    const w = healthWindow(range, healthEndDay(training.endDay, data, hevyIsSample), data.days);
    const measures = trainingBesideHealth(training.data.source, data.source) ? ACTIVITY_MEASURES : ACTIVITY_MEASURES.filter((m) => m.id !== "training");
    body = (
      <>
        {stretch && <StretchCard stretch={stretch} unit={unit} currentYear={currentYear(training, data.source)} />}
        <p className="activity-asof">Apple Health data as of {formatDate(data.export_date)}</p>
        <div className="activity-rows">
          {measures.map((m) => (
            <ActivityRow key={m.id} measure={m} days={days!} window={w} unit={unit} />
          ))}
          <ActivityAxis window={w} />
        </div>
      </>
    );
  }

  return (
    <section className="activity-view" aria-labelledby="activity-title">
      <div className="view-head">
        <h2 id="activity-title" className="display">
          Activity
        </h2>
        <p className="quiet">Averages, month by month</p>
      </div>
      {body}
    </section>
  );
}
