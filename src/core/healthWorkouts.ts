// Splits Apple Health workouts into recordings of a Hevy session (hidden) and the
// owner's other workouts (listed on their day). Pure; matched by instants, filed
// by the viewer's day, so a Hevy sync is matched at once without a re-import.
import { toLocalDay } from "./dates";
import type { HealthWorkout, HevyWorkout } from "./types";

export interface WorkoutMatch {
  /** Hevy workout id → its share of the kcal of its best-overlapping recording, split by time when that recording covers several sessions (only when it has kcal). */
  sessionKcal: Map<string, number>;
  /** Viewer-zone day → that day's own workouts, oldest first. */
  ownByDay: Map<string, HealthWorkout[]>;
}

/** A recording is part of a session when it overlaps it by at least this share of the shorter of the two. */
const MATCH_SHARE = 0.5;
const MIN_DURATION_MS = 1000;

/** A second, hand-typed log of a lifting session: Lose It! strength on a day with a Hevy workout. Kept in one place so it's easy to change. */
const isHandLoggedLift = (w: HealthWorkout) => w.app === "Lose It!" && w.type === "TraditionalStrengthTraining";

interface Span {
  id: string;
  start: number;
  end: number;
}

export function matchHealthWorkouts(health: readonly HealthWorkout[], hevy: readonly HevyWorkout[], timeZone: string): WorkoutMatch {
  const sessions: Span[] = hevy
    .map((w) => ({ id: w.id, start: Date.parse(w.start_time), end: Date.parse(w.end_time) }))
    .sort((a, b) => a.start - b.start);
  const longest = sessions.reduce((max, s) => Math.max(max, s.end - s.start), 0);
  const hevyDays = new Set(hevy.map((w) => toLocalDay(w.start_time, timeZone)));

  /** Per session, the recording with the largest overlap. */
  const best = new Map<string, { overlap: number; workout: HealthWorkout }>();
  const ownByDay = new Map<string, HealthWorkout[]>();

  for (const w of health) {
    const start = Date.parse(w.start);
    const end = Date.parse(w.end);
    const hits = matchingSessions(sessions, longest, start, end);
    if (hits.length > 0) {
      for (const { id, overlap } of hits) {
        const current = best.get(id);
        if (!current || overlap > current.overlap) best.set(id, { overlap, workout: w });
      }
      continue;
    }
    const day = toLocalDay(w.start, timeZone);
    if (isHandLoggedLift(w) && hevyDays.has(day)) continue;
    const list = ownByDay.get(day);
    if (list) list.push(w);
    else ownByDay.set(day, [w]);
  }
  for (const list of ownByDay.values()) list.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

  // One recording often covers back-to-back sessions: its kcal is split among the
  // sessions it's best for, in proportion to the time it shares with each.
  const shares = new Map<HealthWorkout, { id: string; overlap: number }[]>();
  for (const [id, { overlap, workout }] of best) {
    const list = shares.get(workout);
    if (list) list.push({ id, overlap });
    else shares.set(workout, [{ id, overlap }]);
  }
  const sessionKcal = new Map<string, number>();
  for (const [workout, list] of shares) {
    if (workout.kcal === undefined) continue;
    const total = list.reduce((sum, s) => sum + s.overlap, 0);
    for (const { id, overlap } of list) sessionKcal.set(id, Math.round((workout.kcal * overlap) / total));
  }
  return { sessionKcal, ownByDay };
}

/** Every session this span overlaps by at least MATCH_SHARE of the shorter of the two, with the overlap in ms. */
function matchingSessions(sessions: readonly Span[], longest: number, start: number, end: number): { id: string; overlap: number }[] {
  // First session that could reach into [start, end): none longer than `longest` starts earlier.
  let lo = 0;
  let hi = sessions.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sessions[mid]!.start < start - longest) lo = mid + 1;
    else hi = mid;
  }
  const hits: { id: string; overlap: number }[] = [];
  for (let i = lo; i < sessions.length && sessions[i]!.start < end; i++) {
    const s = sessions[i]!;
    const overlap = Math.min(end, s.end) - Math.max(start, s.start);
    if (overlap <= 0) continue;
    const shorter = Math.max(MIN_DURATION_MS, Math.min(end - start, s.end - s.start));
    if (overlap / shorter >= MATCH_SHARE) hits.push({ id: s.id, overlap });
  }
  return hits;
}

const NAMES: Record<string, string> = {
  Walking: "Walk",
  Running: "Run",
  Hiking: "Hike",
  Swimming: "Swim",
  Yoga: "Yoga",
  Pilates: "Pilates",
  FunctionalStrengthTraining: "Functional strength",
  TraditionalStrengthTraining: "Strength training",
  CoreTraining: "Core training",
  HighIntensityIntervalTraining: "High-intensity intervals",
  CrossTraining: "Cross training",
  MixedCardio: "Mixed cardio",
  PreparationAndRecovery: "Recovery",
  Cooldown: "Cooldown",
  Flexibility: "Flexibility",
  Gymnastics: "Gymnastics",
  CardioDance: "Dance",
  Kickboxing: "Kickboxing",
  PaddleSports: "Paddling",
  UnderwaterDiving: "Diving",
};

/** A plain name for a workout type; "Workout" for any type not in the table. */
export const workoutName = (type: string): string => NAMES[type] ?? "Workout";
