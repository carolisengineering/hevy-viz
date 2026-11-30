import { describe, expect, it } from "vitest";
import type { ProgressPoint } from "../core/progress";
import { healthFormat } from "../format";
import { axisTicks, fitDomain, splitAtGaps } from "./progressDraw";

const p = (date: string): ProgressPoint => ({
  date,
  value: 100,
  workoutId: date,
  weightKg: null,
  reps: null,
  durationS: null,
  distanceM: null,
});

describe("splitAtGaps", () => {
  it("keeps a steady run of sessions as one line", () => {
    const points = [p("2026-01-01"), p("2026-01-20"), p("2026-02-10")];
    expect(splitAtGaps(points, 28)).toEqual({ series: points, bridges: [] });
  });

  it("breaks the line across a layoff longer than the limit and bridges it", () => {
    const points = [p("2026-01-01"), p("2026-01-20"), p("2026-04-01"), p("2026-04-08")];
    const { series, bridges } = splitAtGaps(points, 28);
    expect(series).toEqual([points[0], points[1], null, points[2], points[3]]);
    expect(bridges).toEqual([[points[1], points[2]]]);
  });
});

describe("fitDomain", () => {
  it("keeps a floor at zero for values that are never negative", () => {
    const [lo, hi] = fitDomain([2, 100]);
    expect(lo).toBe(0);
    expect(hi).toBeGreaterThan(100);
  });

  it("goes below zero when a value does", () => {
    const [lo, hi] = fitDomain([-0.2, 0.1]);
    expect(lo).toBeLessThan(-0.2);
    expect(hi).toBeGreaterThan(0.1);
  });

  it("pads a single negative value on both sides", () => {
    const [lo, hi] = fitDomain([-0.3]);
    expect(lo).toBeLessThan(-0.3);
    expect(hi).toBeGreaterThan(-0.3);
  });
});

describe("axisTicks", () => {
  it("never repeats a label on a narrow range", () => {
    const format = healthFormat("temperature", "lb");
    const labels = axisTicks([-0.01, 0.07], format).map(format.value);
    expect(labels.length).toBeGreaterThanOrEqual(2);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("keeps five or so ticks on a wide range", () => {
    const format = healthFormat("steps", "lb");
    expect(axisTicks([0, 10_000], format)).toEqual([0, 2000, 4000, 6000, 8000, 10_000]);
  });
});
