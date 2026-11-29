import type { ActivityMeasure, YearAverage } from "../core/health";
import { formatCount, formatHealth, formatWeightChange, formatYearLabel, type Unit } from "../format";

interface Props {
  /** Oldest first; shown newest first. */
  years: readonly YearAverage[];
  measure: ActivityMeasure;
  unit: Unit;
  /** Each year's change, last month minus first; null for a year with one month. Given for body weight only. */
  changes?: ReadonlyMap<string, number | null>;
}

/** The chart's yearly averages as a table: the year (or the part of it the range covers), its average, the days behind it, and with `changes`, the year's change. */
const weightChangeText = (kg: number | null | undefined, unit: Unit) => (kg == null ? "—" : formatWeightChange(kg, unit));

export function ActivityTable({ years, measure, unit, changes }: Props) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Year</th>
            <th className="num">{measure.averageLabel}</th>
            <th className="num">{measure.daysLabel}</th>
            {changes && <th className="num">Change</th>}
          </tr>
        </thead>
        <tbody>
          {years.toReversed().map((y) => (
            <tr key={y.year}>
              <td>{formatYearLabel(y)}</td>
              <td className="num">{formatHealth(measure.id, y.value, unit)}</td>
              <td className="num">{formatCount(y.days)}</td>
              {changes && <td className="num">{weightChangeText(changes.get(y.year), unit)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
