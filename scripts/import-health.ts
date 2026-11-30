// Turns an Apple Health export into data/health.json (git-ignored, never built into dist/).
// Usage: npm run health -- <path to export.zip>
// Reads only apple_health_export/export.xml from the zip. Prints dates, counts and workout app names, never measured values.
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { HEALTH_DATA_FILE, healthOutFile } from "../plugins/personal-data.ts";
import type { HealthDay } from "../src/core/types.ts";
import { ExportReadError, exportXmlLines, importLines } from "./health/read-export.ts";
import { writeJsonAtomically } from "./write-dataset.ts";

const DATA_FILE = "data/health.json";
// HEALTH_OUT redirects the output, so the tests never touch a real data/health.json. An empty value is ignored.
const OUT_FILE = healthOutFile(process.env);
const PROGRESS_EVERY = 1_000_000;
const count = (n: number) => n.toLocaleString("en-US");

/** A third element marks a sleep measure, whose line also counts its nights. */
const MEASURES: [label: string, key: keyof Omit<HealthDay, "date">, nights?: true][] = [
  ["Steps", "steps"],
  ["Distance", "distance_km"],
  ["Active calories", "active_kcal"],
  ["Exercise", "exercise_min"],
  ["Sleep", "sleep_min"],
  ["Body weight", "weight_kg"],
  ["Resting heart rate", "resting_hr"],
  ["Deep sleep", "deep_min", true],
  ["REM sleep", "rem_min", true],
  ["Core sleep", "core_min", true],
  ["Awake", "awake_min", true],
  ["Respiratory rate", "resp_rate", true],
  ["Wrist temperature", "wrist_temp_c", true],
];

const zipPath = process.argv[2];
if (!zipPath) {
  console.error("Usage: npm run health -- <path to export.zip>");
  process.exit(1);
}

let progressShown = false;
try {
  const dataset = await importLines(exportXmlLines(zipPath), new Date(), (linesRead) => {
    if (linesRead % PROGRESS_EVERY === 0) {
      progressShown = true;
      process.stdout.write(`\rRead ${count(linesRead)} lines…`);
    }
  });
  if (progressShown) process.stdout.write("\n");
  await mkdir(dirname(OUT_FILE), { recursive: true });
  await writeJsonAtomically(OUT_FILE, dataset);
  console.log(`Imported ${count(dataset.days.length)} days → ${OUT_FILE === HEALTH_DATA_FILE ? DATA_FILE : OUT_FILE}`);
  for (const [label, key, nights] of MEASURES) {
    const dates = dataset.days.filter((d) => d[key] !== undefined).map((d) => d.date);
    const n = nights ? `, ${count(dates.length)} ${dates.length === 1 ? "night" : "nights"}` : "";
    console.log(`${label}: ${dates.length > 0 ? `${dates[0]} to ${dates[dates.length - 1]}${n}` : "none"}`);
  }
  // App names, most workouts first: a device name here (which can hold a person's name) would show at once.
  const apps = new Map<string, number>();
  for (const w of dataset.workouts ?? []) apps.set(w.app, (apps.get(w.app) ?? 0) + 1);
  const byCount = [...apps].sort((a, b) => b[1] - a[1]).map(([app, n]) => `${app} ${count(n)}`);
  console.log(`Workouts: ${count(dataset.workouts?.length ?? 0)}${byCount.length > 0 ? ` (${byCount.join(", ")})` : ""}`);
} catch (error) {
  if (progressShown) process.stdout.write("\n");
  if (error instanceof ExportReadError) {
    console.error("Couldn't read apple_health_export/export.xml from that file. Use the zip from Health → your profile → Export All Health Data.");
  } else if (error instanceof Error) {
    console.error(error.message); // dates and record types only, never values
  } else {
    throw error;
  }
  // Not process.exit: it can cut off stderr when that is a pipe.
  process.exitCode = 1;
}
