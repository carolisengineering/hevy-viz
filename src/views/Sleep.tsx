import "./Activity.css";
import { useMemo } from "react";
import { ActivityAxis } from "../components/ActivityAxis";
import { ActivityRow } from "../components/ActivityRow";
import { HealthImportHelp } from "../components/HealthImportHelp";
import { SleepComparisons } from "../components/SleepComparisons";
import { healthEndDay, healthWindow, SLEEP_MEASURES, sleepDays } from "../core/health";
import { cachedCompareSleep } from "../core/sleepCompare";
import type { DateRange } from "../core/ranges";
import type { Training } from "../core/training";
import { formatDate, TEMPERATURE_COMPARED, type Unit } from "../format";
import type { HealthState } from "../hooks/useHealth";
import { routeHref } from "../hooks/useRoute";
import { TIME_ZONE } from "../hooks/useTraining";

interface Props {
  training: Training;
  health: HealthState;
  range: DateRange;
  unit: Unit;
  /** Whether the Hevy data is the sample, whose end day says nothing about a real health export. */
  hevyIsSample: boolean;
}

/** Eight sleep measures from Apple Health, each a row of monthly averages on one shared timeline, like the Activity tab. */
export function Sleep({ training, health, range, unit, hevyIsSample }: Props) {
  const days = useMemo(() => (health.status === "ready" ? sleepDays(health.data.days) : null), [health]);
  // Doesn't depend on the range or the unit, so it's worked out once per load, not on every visit to the tab.
  const comparison = health.status === "ready" ? cachedCompareSleep(health.data, training, TIME_ZONE) : null;
  let body;
  if (health.status === "loading") {
    body = <p className="quiet">Loading…</p>;
  } else if (health.status === "error") {
    body = <p className="notice">{health.message}</p>;
  } else if (health.status === "none") {
    body = <HealthImportHelp />;
  } else {
    const { data } = health;
    // The Activity tab's window, so both tabs show the same months.
    const w = healthWindow(range, healthEndDay(training.endDay, data, hevyIsSample), data.days);
    body = (
      <>
        <p className="activity-asof">Apple Health data as of {formatDate(data.export_date)}</p>
        <div className="activity-rows">
          {SLEEP_MEASURES.map((m) => (
            <ActivityRow key={m.id} measure={m} days={days!} window={w} unit={unit} href={routeHref({ view: "sleep", measure: m.id })} />
          ))}
          <ActivityAxis window={w} />
        </div>
        <SleepComparisons comparison={comparison!} unit={unit} />
        <p className="quiet sleep-note">Wrist temperature is {TEMPERATURE_COMPARED}.</p>
      </>
    );
  }

  return (
    <section className="activity-view sleep-view" aria-labelledby="sleep-title">
      <div className="view-head">
        <h2 id="sleep-title" className="display">
          Sleep
        </h2>
        <p className="quiet">Averages, month by month</p>
      </div>
      {body}
    </section>
  );
}
