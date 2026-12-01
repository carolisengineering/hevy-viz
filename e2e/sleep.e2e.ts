import type { HealthDataset } from "../src/core/types.ts";
import { expect, readHealthSample, serveHealth, serveSynced, syncedEndingDaysAgo, test } from "./fixtures.ts";

const rows = (page: import("@playwright/test").Page) => page.locator(".activity-row");

const LABELS = ["Time asleep", "Deep sleep", "REM sleep", "Core sleep", "Awake", "Resting heart rate", "Respiratory rate", "Wrist temperature"];
const IDS = ["asleep", "deep", "rem", "core", "awake", "heart-rate", "respiratory", "temperature"];
const COMPARED = "Wrist temperature is compared with your usual over all nights, not Apple's baseline.";

/** The health sample as an export made before sleep stages, respiratory rate and wrist temperature were imported. */
function beforeSleepStages(): HealthDataset {
  const health = readHealthSample();
  health.days = health.days.map(({ deep_min: _d, rem_min: _r, core_min: _c, awake_min: _a, resp_rate: _b, wrist_temp_c: _t, ...rest }) => rest);
  return health;
}

test("shows eight sleep measures in order, each a link to its page", async ({ page }) => {
  await page.goto("/#/sleep");
  await expect(page.getByRole("heading", { name: "Sleep", exact: true })).toBeVisible();
  await expect(page.getByText("Averages, month by month")).toBeVisible();
  await expect(page.getByText("Apple Health data as of Nov 13, 2026")).toBeVisible();
  await expect(rows(page)).toHaveCount(8);
  await expect(rows(page).locator(".activity-label")).toHaveText(LABELS);
  const hrefs = await rows(page).evaluateAll((els) => els.map((el) => el.getAttribute("href")));
  expect(hrefs).toEqual(IDS.map((m) => `#/sleep/${m}`));
  const value = (i: number) => rows(page).nth(i).locator(".activity-value strong");
  await expect(value(0)).toHaveText(/^\dh\d\d$/);
  await expect(value(1)).toHaveText(/^\d+ min$/);
  await expect(value(5)).toHaveText(/^\d+ bpm$/);
  await expect(value(6)).toHaveText(/^\d+\.\d breaths\/min$/);
  await expect(value(7)).toHaveText(/^([+−]\d+\.\d|0\.0) °F$/);
  await expect(page.locator(".stretch")).toHaveCount(0);
});

test("puts the Sleep tab after Activity", async ({ page }) => {
  await page.goto("/#/sleep/deep");
  const tabs = page.getByRole("navigation", { name: "Views" }).getByRole("link");
  await expect(tabs).toHaveText(["Overview", "Exercises", "Balance", "Calendar", "Activity", "Sleep"]);
  await expect(tabs.last()).toHaveAttribute("aria-current", "page");
});

test("says where each measure starts", async ({ page }) => {
  await page.goto("/#/sleep");
  const sub = (i: number) => rows(page).nth(i).locator(".activity-sub");
  await expect(sub(0)).toHaveText("starts Jun 2025");
  for (const i of [1, 2, 3, 4]) await expect(sub(i)).toHaveText("before sleep stages");
  for (const i of [5, 6]) await expect(sub(i)).toHaveText("before your Watch");
  await expect(sub(7)).toHaveText("before your Watch measured it");
});

test("says what temperature is compared with", async ({ page }) => {
  await page.goto("/#/sleep");
  await expect(page.getByText(COMPARED)).toBeVisible();
  await expect(rows(page).nth(7)).toHaveAttribute("aria-label", /compared with your usual over all nights, not Apple's baseline$/);
});

test("follows the unit switch on wrist temperature", async ({ page }) => {
  await page.goto("/#/sleep");
  await page.click('button[role=radio]:has-text("kg")');
  await expect(rows(page).nth(7).locator(".activity-value strong")).toHaveText(/°C$/);
});

test("loads an export made before sleep stages", async ({ page }) => {
  await serveHealth(page, beforeSleepStages());
  await page.goto("/#/sleep");
  for (const i of [1, 2, 3, 4, 6, 7]) {
    await expect(rows(page).nth(i)).toContainText("No data in this range");
    await expect(rows(page).nth(i).locator(".activity-sub")).toHaveCount(0);
  }
  for (const i of [0, 5]) await expect(rows(page).nth(i).locator("path.activity-line")).toBeAttached();
});

test("explains how to import when there is no health data", async ({ page }) => {
  await serveSynced(page, syncedEndingDaysAgo(0));
  await serveHealth(page, null);
  await page.goto("/#/sleep");
  await expect(page.getByText("npm run health")).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
});

test.describe("detail pages", () => {
  const yearRows = (page: import("@playwright/test").Page) => page.locator(".activity-detail .box").last().locator("tbody tr");

  test("opens one page per kind of measure", async ({ page }) => {
    for (const [id, label] of [
      ["asleep", "Time asleep"],
      ["deep", "Deep sleep"],
      ["heart-rate", "Resting heart rate"],
      ["respiratory", "Respiratory rate"],
      ["temperature", "Wrist temperature"],
    ]) {
      await page.goto(`/#/sleep/${id}`);
      await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible();
      await expect(page.locator(".chart-box svg").first()).toBeVisible();
      await expect(page.getByRole("heading", { name: "Year by year" })).toBeVisible();
      await expect(page.locator("a.back")).toHaveText("Sleep");
      await expect(page.locator("a.back")).toHaveAttribute("href", "#/sleep");
    }
  });

  test("words the pages for nights", async ({ page }) => {
    await page.goto("/#/sleep/respiratory");
    await expect(page.getByText("Averages, by month and by year")).toBeVisible();
    await expect(page.getByText(/^Average over nights with data, by month\./)).toBeVisible();
  });

  test("labels the sleep tables in nights", async ({ page }) => {
    await page.goto("/#/sleep/deep");
    await expect(page.locator("th", { hasText: /^Average$/ })).toBeVisible();
    await expect(page.locator("th", { hasText: "Nights with data" })).toBeVisible();
  });

  test("says when sleep stages start", async ({ page }) => {
    await page.goto("/#/sleep/deep");
    await expect(page.getByText("Sleep stages start October 2025", { exact: true })).toBeVisible();
    await page.goto("/#/sleep/temperature");
    await expect(page.getByText("Wrist temperature starts March 2026", { exact: true })).toBeVisible();
  });

  test("says what the temperature change is measured from", async ({ page }) => {
    await page.goto("/#/sleep/temperature");
    await expect(page.getByText("Compared with your usual over all nights, not Apple's baseline.", { exact: true })).toBeVisible();
    await page.goto("/#/sleep/respiratory");
    await expect(page.getByText(/not Apple's baseline/)).toHaveCount(0);
  });

  test("shows temperature in the unit chosen", async ({ page }) => {
    await page.goto("/#/sleep/temperature");
    await expect(yearRows(page).first().locator("td").nth(1)).toHaveText(/°F$/);
    await page.click('button[role=radio]:has-text("kg")');
    await expect(yearRows(page).first().locator("td").nth(1)).toHaveText(/°C$/);
  });

  test("keeps the temperature line inside its chart when it goes below zero", async ({ page }) => {
    await page.goto("/#/sleep/temperature");
    const svg = await page.locator(".chart-box svg").first().boundingBox();
    const lines = page.locator(".chart-box path.series-line");
    await expect(lines.first()).toBeAttached();
    for (const box of await lines.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()))) {
      expect(box.top).toBeGreaterThanOrEqual(svg!.y);
      expect(box.bottom).toBeLessThanOrEqual(svg!.y + svg!.height);
    }
  });

  test("offers no Show all time for a measure with no data at all", async ({ page }) => {
    await serveHealth(page, beforeSleepStages());
    await page.goto("/#/sleep/deep");
    await page.click('button[role=radio]:has-text("90 days")');
    await expect(page.getByText("No data in this range.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Show all time" })).toHaveCount(0);
  });

  test("has no dead button on an old export at all time", async ({ page }) => {
    await serveHealth(page, beforeSleepStages());
    await page.goto("/#/sleep/deep");
    await page.click('button[role=radio]:has-text("All time")');
    await expect(page.getByText("No data in this range.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Show all time" })).toHaveCount(0);
  });
});

test.describe("comparisons", () => {
  // The sample's workouts start at 17:xx UTC; far east of UTC they'd move to the next day.
  test.use({ timezoneId: "UTC" });
  const section = (page: import("@playwright/test").Page) => page.locator(".sleep-compare");

  test("shows the planted finding on the sample", async ({ page }) => {
    await page.goto("/#/sleep");
    await expect(section(page).getByRole("heading", { name: "How exercise lines up with your sleep" })).toBeVisible();
    await expect(section(page)).toContainText("All nights since");
    await expect(section(page)).toContainText("each compared with nights on the same weekday in the same three months.");
    await expect(section(page).getByText(/^After lifting days \(/)).toBeVisible();
    await expect(section(page).locator("tr", { hasText: "Deep sleep" }).locator("td").first()).toHaveText(/^\+\d+ min$/);
    await expect(section(page).getByText(/^Nothing clear for:/)).toHaveText(/^Nothing clear for: steps \(\d+ vs\. \d+ nights\)\.$/);
    await expect(section(page).getByText(/^Too few nights for:/)).toContainText("late workouts");
    await expect(section(page).getByText("A difference shows only when it's too large to be chance. Resting heart rate is the next day's figure.")).toBeVisible();
  });

  test("asks for Hevy data beside a real export", async ({ page }) => {
    const health = readHealthSample();
    health.source = "apple-health";
    await serveHealth(page, health);
    await page.goto("/#/sleep");
    await expect(section(page).getByText("Sync your Hevy workouts to compare them with your sleep.")).toBeVisible();
    await expect(section(page).getByText(/^After /)).toHaveCount(0);
  });

  test("compares an export made before sleep stages", async ({ page }) => {
    await serveHealth(page, beforeSleepStages());
    await page.goto("/#/sleep");
    await expect(section(page).getByRole("heading", { name: "How exercise lines up with your sleep" })).toBeVisible();
    await expect(section(page).getByText(/^Too few nights for:/)).toContainText("late workouts");
  });
});
