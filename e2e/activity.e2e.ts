import type { HealthDataset } from "../src/core/types.ts";
import { expect, readHealthSample, serveHealth, serveSynced, syncedEndingDaysAgo, test } from "./fixtures.ts";

const rows = (page: import("@playwright/test").Page) => page.locator(".activity-row");

const LABELS = [
  "Training days per week",
  "Steps per day",
  "Distance per day",
  "Exercise per day",
  "Active calories per day",
  "Sleep per night",
  "Body weight",
  "Resting heart rate",
];

test("shows eight measures in order, each a link to its page", async ({ page }) => {
  await page.goto("/#/activity");
  await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
  await expect(page.getByText("Apple Health data as of Nov 13, 2026")).toBeVisible();
  await expect(rows(page)).toHaveCount(8);
  await expect(rows(page).locator(".activity-label")).toHaveText(LABELS);
  const hrefs = await rows(page).evaluateAll((els) => els.map((el) => el.getAttribute("href")));
  expect(hrefs).toEqual(["training", "steps", "distance", "exercise", "calories", "sleep", "weight", "heart-rate"].map((m) => `#/activity/${m}`));
  await expect(rows(page).nth(1)).toHaveAttribute("aria-label", /Steps per day.*average/);
  await expect(rows(page).first().locator(".activity-value strong")).toHaveText(/^\d\.\d a week$/);
  await expect(rows(page).nth(6).locator(".activity-value strong")).toHaveText(/^\d+\.\d lb$/);
  await expect(rows(page).nth(7).locator(".activity-value strong")).toHaveText(/^\d+ bpm$/);
});

test("says where the Watch data starts", async ({ page }) => {
  await page.goto("/#/activity");
  await expect(rows(page).nth(3)).toContainText("before your Watch");
  await expect(rows(page).nth(1)).not.toContainText("before your Watch");
});

test("says where training and the Watch start", async ({ page }) => {
  await page.goto("/#/activity");
  // The sample's workouts start in the window's first month, so there is no blank stretch to explain.
  await expect(rows(page).first().locator(".activity-sub")).toHaveCount(0);
  await expect(rows(page).nth(7).locator(".activity-sub")).toHaveText("before your Watch");
  await expect(rows(page).nth(6).locator(".activity-sub")).toHaveCount(0);
});

test("leaves training out beside a real export when Hevy is the sample", async ({ page }) => {
  const health = readHealthSample();
  health.source = "apple-health";
  await serveHealth(page, health);
  await page.goto("/#/activity");
  await expect(rows(page)).toHaveCount(7);
  await expect(rows(page).first().locator(".activity-label")).toHaveText("Steps per day");
});

test("loads an export made before weight and heart rate", async ({ page }) => {
  const health = readHealthSample();
  health.days = health.days.map(({ weight_kg: _w, resting_hr: _hr, ...rest }) => rest);
  await serveHealth(page, health);
  await page.goto("/#/activity");
  await expect(rows(page).nth(6)).toContainText("No data in this range");
  await expect(rows(page).nth(7)).toContainText("No data in this range");
  await expect(rows(page).nth(7)).not.toContainText("before your Watch");
  for (const i of [0, 1, 2, 3, 4, 5]) await expect(rows(page).nth(i).locator("path.activity-line")).toBeAttached();
});

test("stops the training row at a stale sync", async ({ page }) => {
  // Hevy last synced Sep 14, 60 days before the sample export of Nov 13; its last workout was that day.
  const syncedAt = Date.parse("2026-09-14T20:00:00Z");
  const hevy = syncedEndingDaysAgo(Math.round((Date.now() - syncedAt) / 86_400_000));
  hevy.synced_at = new Date(syncedAt).toISOString();
  await serveSynced(page, hevy);
  await serveHealth(page, readHealthSample());
  await page.goto("/#/activity");
  await expect(rows(page).nth(1).locator(".activity-when")).toHaveText("Oct");
  // The weeks since the sync aren't drawn as rest: the row's last month is the sync's.
  await expect(rows(page).first().locator(".activity-when")).toHaveText("Sep");
});

test("says so when a measure has no data in the range", async ({ page }) => {
  const health = readHealthSample();
  const cut = health.days.at(-120)!.date;
  health.days = health.days.map((d) => {
    if (d.date < cut) return d;
    const { sleep_min: _sleep, ...rest } = d;
    return rest;
  });
  await serveHealth(page, health);
  await page.goto("/#/activity");
  await page.click('button[role=radio]:has-text("90 days")');
  await expect(rows(page).nth(5)).toContainText("No data in this range");
  await expect(rows(page).nth(1)).not.toContainText("No data in this range");
});

test("says when a measure that isn't the Watch's starts, in words", async ({ page }) => {
  const health = readHealthSample();
  health.days = health.days.map((d) => {
    if (d.date >= "2025-06-01") return d;
    const { sleep_min: _sleep, ...rest } = d;
    return rest;
  });
  await serveHealth(page, health);
  await page.goto("/#/activity");
  await expect(rows(page).nth(5).locator(".activity-sub")).toHaveText("starts Jun 2025");
  await expect(rows(page).nth(5)).toHaveAttribute("aria-label", /, data starts Jun 2025$/);
  await expect(rows(page).nth(1).locator(".activity-sub")).toHaveCount(0);
  await expect(rows(page).nth(3).locator(".activity-sub")).toHaveText("before your Watch");
  await expect(rows(page).nth(3)).toHaveAttribute("aria-label", /, no data before your Watch$/);
});

test("draws a dot for each month that stands alone in a row", async ({ page }) => {
  const health = readHealthSample();
  health.days = health.days.map((d) => {
    if (["2025-06", "2025-08", "2025-09"].includes(d.date.slice(0, 7))) return d;
    const { sleep_min: _sleep, ...rest } = d;
    return rest;
  });
  await serveHealth(page, health);
  await page.goto("/#/activity");
  // Jun stands alone; Aug and Sep are joined by a line segment.
  await expect(rows(page).nth(5).locator(".activity-dot")).toHaveCount(1);
});

test("explains how to import when there is no health data", async ({ page }) => {
  await serveSynced(page, syncedEndingDaysAgo(0));
  await serveHealth(page, null);
  await page.goto("/#/activity");
  await expect(page.getByText("npm run health")).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
});

test("ends on the export date when the export is older than today", async ({ page }) => {
  const health = readHealthSample();
  health.export_date = "2026-08-20";
  health.days = health.days.filter((d) => d.date <= health.export_date);
  await serveSynced(page, syncedEndingDaysAgo(0));
  await serveHealth(page, health);
  await page.setViewportSize({ width: 1280, height: 800 }); // wide enough to label every month
  await page.goto("/#/activity");
  await expect(page.getByText("Apple Health data as of Aug 20, 2026")).toBeVisible();
  // July is the last complete month before the export; today's end day would name a later one.
  await expect(rows(page).nth(1).locator(".activity-when")).toHaveText("Jul");
  await expect(page.locator(".activity-tick").last()).toHaveText("Aug");
});

test("keeps a real export's last days beside the Hevy sample", async ({ page }) => {
  const health = readHealthSample();
  health.source = "apple-health";
  health.export_date = "2027-01-05";
  health.days = [...health.days, { date: "2026-12-14", steps: 9000 }, { date: "2026-12-20", steps: 9000 }];
  await serveHealth(page, health);
  await page.goto("/#/activity");
  await expect(page.getByText("Apple Health data as of Jan 5, 2027")).toBeVisible();
  // December is the last complete month; the Hevy sample's end day would stop at November.
  await expect(rows(page).first().locator(".activity-when")).toHaveText("Dec 2026");
});

test("marks the month of the latest figure and labels the timeline", async ({ page }) => {
  await page.goto("/#/activity");
  await expect(page.locator(".activity-mark")).toHaveCount(8);
  await expect(page.locator(".activity-tick").first()).toBeVisible();
  await page.click('button[role=radio]:has-text("90 days")');
  await expect(page.locator(".activity-tick").last()).toHaveText("Nov");
});

test("keeps the Watch note clear of the line", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/activity");
  const note = rows(page).nth(3).locator(".activity-sub");
  await expect(note).toHaveText("before your Watch");
  const [n, chart] = await Promise.all([note.boundingBox(), rows(page).nth(3).locator(".activity-chart").boundingBox()]);
  expect(n!.y + n!.height <= chart!.y + 1 || n!.x + n!.width <= chart!.x + 1).toBe(true);
});

test("says nothing about the Watch in a window that has it", async ({ page }) => {
  await page.goto("/#/activity");
  await page.click('button[role=radio]:has-text("90 days")');
  await expect(rows(page).nth(3)).not.toContainText("before your Watch");
});

/** Ten years of steps and nothing else, 2016-03-01 to 2026-11-13. */
function decade(): HealthDataset {
  const days = [];
  for (let t = Date.UTC(2016, 2, 1); t <= Date.UTC(2026, 10, 13); t += 86_400_000) {
    days.push({ date: new Date(t).toISOString().slice(0, 10), steps: 6000 + (t / 86_400_000) % 2000 });
  }
  return { source: "apple-health", imported_at: "2026-11-13T12:00:00Z", export_date: "2026-11-13", days };
}

for (const width of [390, 1280]) {
  test(`keeps the axis labels apart on ten years at ${width}px`, async ({ page }) => {
    await serveHealth(page, decade());
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/#/activity");
    await page.evaluate(() => document.fonts.ready);
    const ticks = page.locator(".activity-tick");
    await expect(ticks.last()).toHaveText("2026");
    const boxes = await ticks.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => [r.left, r.right]));
    expect(boxes.length).toBeGreaterThan(3);
    for (let i = 1; i < boxes.length; i++) expect(boxes[i][0]).toBeGreaterThan(boxes[i - 1][1]);
    expect(boxes[0][0]).toBeGreaterThanOrEqual(0);
    expect(boxes.at(-1)![1]).toBeLessThanOrEqual(width);
  });
}

test("keeps the axis labels apart on the whole sample at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/activity");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator(".activity-tick").first()).toBeVisible();
  const boxes = await page.locator(".activity-tick").evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => [r.left, r.right]));
  expect(boxes.length).toBeGreaterThan(0);
  for (let i = 1; i < boxes.length; i++) expect(boxes[i][0]).toBeGreaterThan(boxes[i - 1][1]);
});

test.describe("detail page", () => {
  // The sample's last workout is Nov 12 at 17:35 UTC, so its last day (and the window's end) is Nov 13
  // only east of about UTC+6:25. Pin a zone so the labels don't depend on where the test runs.
  test.use({ timezoneId: "Asia/Tokyo" });

  test("opens from the Steps row with a back link to Activity", async ({ page }) => {
    await page.goto("/#/activity");
    await rows(page).nth(1).click();
    await expect(page).toHaveURL(/#\/activity\/steps$/);
    await expect(page.getByRole("heading", { name: "Steps per day" })).toBeVisible();
    await expect(page.locator("a.back")).toHaveText("Activity");
    await page.locator("a.back").click();
    await expect(page).toHaveURL(/#\/activity$/);
    await expect(rows(page)).toHaveCount(8);
  });

  test("arrow keys move a tooltip showing the month and value", async ({ page }) => {
    await page.goto("/#/activity/steps");
    const hit = page.locator("rect.hit");
    const tip = page.locator(".tooltip");
    await hit.focus();
    await expect(tip).toHaveCSS("opacity", "1");
    // It opens on the latest month, Nov 2026, which has 13 days so far.
    await expect(tip).toContainText("Nov 2026");
    await expect(tip).toContainText("13 days with data");
    const first = (await tip.textContent())!;
    await page.keyboard.press("ArrowLeft");
    await expect(tip).toContainText("Oct 2026");
    await expect(tip).not.toHaveText(first);
    await page.keyboard.press("ArrowRight");
    await expect(tip).toContainText("Nov 2026");
  });

  const yearRows = (page: import("@playwright/test").Page) => page.locator(".activity-detail .box").nth(1).locator("tbody tr");

  test("the yearly table sits below the chart without toggling, newest first, partial year labeled", async ({ page }) => {
    await page.goto("/#/activity/steps");
    await expect(page.locator("path.series-line").first()).toBeVisible();
    const chart = await page.locator(".chart-wrap").boundingBox();
    const table = await page.locator(".activity-detail .box").nth(1).boundingBox();
    expect(table!.y).toBeGreaterThanOrEqual(chart!.y + chart!.height);
    expect(await yearRows(page).count()).toBeGreaterThanOrEqual(2);
    await expect(yearRows(page).first().locator("td").first()).toHaveText("2026, to Nov 13");
    await expect(page.locator("th", { hasText: "Days with data" })).toBeVisible();
    await expect(yearRows(page).first().locator("td").nth(1)).toHaveText(/^[\d,]+$/);
    await expect(yearRows(page).first().locator("td").nth(2)).toHaveText(/^\d+$/);
  });

  test("Show table swaps the chart for the months, newest first, and the year table stays", async ({ page }) => {
    await page.goto("/#/activity/steps");
    await page.click("text=Show table");
    await expect(page.locator("rect.hit")).toHaveCount(0);
    const months = page.locator(".activity-detail .box").first().locator("tbody tr");
    await expect(months.first().locator("td").first()).toHaveText("Nov 2026");
    await expect(months.nth(1).locator("td").first()).toHaveText("Oct 2026");
    await expect(months.first().locator("td").nth(2)).toHaveText("13");
    await expect(page.getByText("by month, newest first")).toBeVisible();
    await expect(page.getByText("A raspberry mark")).toHaveCount(0);
    await expect(yearRows(page).first()).toBeVisible();
  });

  test("a year cut at the start of the range is labeled too", async ({ page }) => {
    await page.goto("/#/activity/steps");
    await page.click('button[role=radio]:has-text("1 year")');
    await expect(yearRows(page).first().locator("td").first()).toHaveText("2026, to Nov 13");
    await expect(yearRows(page).last().locator("td").first()).toHaveText("2025, from Nov 13");
  });

  test("a year cut by the measure's own start is labeled from that day", async ({ page }) => {
    await page.goto("/#/activity/exercise");
    await expect(yearRows(page).last().locator("td").first()).toHaveText(/^2025, from Jun \d+$/);
  });

  test("the plot uses nearly the whole box on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/#/activity/steps");
    const [hit, wrap] = await Promise.all([page.locator("rect.hit").boundingBox(), page.locator(".chart-wrap").boundingBox()]);
    expect(hit!.width).toBeGreaterThan(wrap!.width * 0.75);
  });

  test("a year's mark breaks where a month has no data", async ({ page }) => {
    const health = readHealthSample();
    health.days = health.days.filter((d) => !d.date.startsWith("2026-05"));
    await serveHealth(page, health);
    await page.goto("/#/activity/steps");
    // The sample starts in Nov 2024: a run each for 2024 and 2025, and 2026 is Jan-Apr and Jun-Nov.
    await expect(page.locator("line.year-mark")).toHaveCount(4);
  });

  test("switching lb and kg changes distance between mi and km", async ({ page }) => {
    await page.goto("/#/activity/distance");
    await page.click('button[role=radio]:has-text("lb")');
    await page.locator("rect.hit").focus();
    await expect(page.locator(".tooltip")).toContainText("mi");
    await page.click('button[role=radio]:has-text("kg")');
    await page.locator("rect.hit").focus();
    await expect(page.locator(".tooltip")).toContainText("km");
    await expect(yearRows(page).first()).toContainText("km");
    await page.click("text=Show table");
    await expect(page.locator("tbody tr").first()).toContainText("km");
    await page.click('button[role=radio]:has-text("lb")');
    await expect(page.locator("tbody tr").first()).toContainText("mi");
    await expect(yearRows(page).first()).toContainText("mi");
  });

  test("the detail page ends on the export date when the export is older than today", async ({ page }) => {
    const health = readHealthSample();
    health.export_date = "2026-08-20";
    health.days = health.days.filter((d) => d.date <= health.export_date);
    await serveSynced(page, syncedEndingDaysAgo(0));
    await serveHealth(page, health);
    await page.goto("/#/activity/steps");
    await expect(yearRows(page).first().locator("td").first()).toHaveText("2026, to Aug 20");
  });

  test("offers Show all time only when the range isn't already all time", async ({ page }) => {
    const health = readHealthSample();
    // Sleep stops before the last 90 days, so all time has some.
    health.days = health.days.map(({ sleep_min, ...rest }) => (rest.date >= "2026-08-01" ? rest : { ...rest, sleep_min }));
    await serveHealth(page, health);
    await page.goto("/#/activity/sleep");
    await page.click('button[role=radio]:has-text("90 days")');
    await expect(page.getByText("No data in this range.")).toBeVisible();
    await page.getByRole("button", { name: "Show all time" }).click();
    await expect(page.getByRole("radio", { name: "All time" })).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("path.series-line").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Show all time" })).toHaveCount(0);
  });

  test("offers no Show all time for a measure with no data at all", async ({ page }) => {
    const health = readHealthSample();
    health.days = health.days.map(({ sleep_min: _sleep, ...rest }) => rest);
    await serveHealth(page, health);
    await page.goto("/#/activity/sleep");
    await page.click('button[role=radio]:has-text("90 days")');
    await expect(page.getByText("No data in this range.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Show all time" })).toHaveCount(0);
  });

  test("opens the three new pages", async ({ page }) => {
    for (const [slug, label] of [
      ["training", "Training days per week"],
      ["weight", "Body weight"],
      ["heart-rate", "Resting heart rate"],
    ]) {
      await page.goto(`/#/activity/${slug}`);
      await expect(page.getByRole("heading", { name: label })).toBeVisible();
      await expect(page.locator("path.series-line").first()).toBeVisible();
      await expect(page.getByRole("heading", { name: "Year by year" })).toBeVisible();
      expect(await yearRows(page).count()).toBeGreaterThanOrEqual(2);
    }
  });

  test("words each new page for what it measures", async ({ page }) => {
    await page.goto("/#/activity/training");
    await expect(page.getByText("Days a week, by month and by year")).toBeVisible();
    await expect(page.getByText(/^Hevy workouts start \w+ \d{4}$/)).toBeVisible();
    await expect(page.getByText(/^Training days per week, by month\./)).toBeVisible();
    await page.goto("/#/activity/heart-rate");
    await expect(page.getByText("Averages, by month and by year")).toBeVisible();
    await expect(page.getByText(/^Apple Watch data starts \w+ \d{4}$/)).toBeVisible();
    await page.goto("/#/activity/weight");
    await expect(page.getByText("Averages, by month and by year")).toBeVisible();
    await expect(page.getByText(/data starts|workouts start/)).toHaveCount(0);
  });

  test("shows each year's change on the weight page only", async ({ page }) => {
    await page.goto("/#/activity/weight");
    await expect(page.locator("th", { hasText: "Change" })).toBeVisible();
    await expect(page.locator("th", { hasText: /^Average$/ })).toBeVisible();
    await expect(yearRows(page).first().locator("td").nth(3)).toHaveText(/^[−+]\d+\.\d lb$|^0\.0 lb$/);
    await page.goto("/#/activity/steps");
    await expect(yearRows(page).first()).toBeVisible();
    await expect(page.locator("th", { hasText: "Change" })).toHaveCount(0);
  });

  test("labels the training table in days a week", async ({ page }) => {
    await page.goto("/#/activity/training");
    await expect(page.locator("th", { hasText: "Days a week" })).toBeVisible();
    await expect(page.locator("th", { hasText: "Days covered" })).toBeVisible();
    await expect(yearRows(page).first().locator("td").nth(1)).toHaveText(/a week$/);
    await page.click("text=Show table");
    await expect(page.locator(".activity-detail .box").first().locator("th", { hasText: "Days a week" })).toBeVisible();
  });

  test("says why the training page is empty beside a real export", async ({ page }) => {
    const health = readHealthSample();
    health.source = "apple-health";
    await serveHealth(page, health);
    await page.goto("/#/activity/training");
    await page.click('button[role=radio]:has-text("90 days")');
    await expect(page.getByText("No Hevy workouts to show beside this export.")).toBeVisible();
    await expect(page.getByText("No data in this range.")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Show all time" })).toHaveCount(0);
  });

  test("follows the unit switch on the weight page", async ({ page }) => {
    await page.goto("/#/activity/weight");
    await page.click('button[role=radio]:has-text("kg")');
    await expect(yearRows(page).first().locator("td").nth(1)).toHaveText(/^\d+\.\d kg$/);
    await expect(yearRows(page).first().locator("td").nth(3)).toHaveText(/ kg$/);
    await page.locator("rect.hit").focus();
    await expect(page.locator(".tooltip")).toContainText("kg");
  });

  test("exercise says where the Watch data starts", async ({ page }) => {
    await page.goto("/#/activity/exercise");
    await expect(page.getByText(/Apple Watch data starts \w+ \d{4}/)).toBeVisible();
    await page.goto("/#/activity/steps");
    await expect(page.getByText(/Apple Watch data starts/)).toHaveCount(0);
  });

  test("a missing month breaks the line instead of bridging it", async ({ page }) => {
    const health = readHealthSample();
    health.days = health.days.filter((d) => !d.date.startsWith("2026-05"));
    await serveHealth(page, health);
    await page.goto("/#/activity/steps");
    await expect(page.locator("path.series-line").nth(1)).toBeAttached();
  });

  for (const width of [390, 1280]) {
    test(`fits the page at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/#/activity/steps");
      await expect(page.locator("path.series-line").first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
});

const card = (page: import("@playwright/test").Page) => page.locator(".stretch");

test("compares the last four weeks on the demo", async ({ page }) => {
  await page.goto("/#/activity");
  await expect(card(page).getByRole("heading", { name: "Last 4 weeks" })).toBeVisible();
  await expect(card(page)).toContainText("Oct 16 – Nov 12");
  await expect(card(page).locator("tbody tr th")).toHaveText(["Training", "Steps", "Distance", "Exercise", "Active calories", "Sleep"]);
  await expect(card(page).locator("caption")).toContainText("Oct 16 – Nov 12");
  const cardFirst = await page.evaluate(() => {
    const [c, r] = [document.querySelector(".stretch"), document.querySelector(".activity-rows")];
    return !!c && !!r && !!(c.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(cardFirst).toBe(true);
});

test("keeps the card the same whatever the range", async ({ page }) => {
  await page.goto("/#/activity");
  const before = await card(page).innerText();
  await page.click('button[role=radio]:has-text("90 days")');
  await expect(page.locator('button[role=radio]:has-text("90 days")')).toHaveAttribute("aria-checked", "true");
  expect(await card(page).innerText()).toBe(before);
});

test("fits the card on a phone screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/activity");
  await expect(card(page)).toBeVisible();
  const fits = await card(page).evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(fits).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("leaves out training beside a real export", async ({ page }) => {
  const health = readHealthSample();
  health.source = "apple-health";
  health.export_date = "2027-01-05";
  health.days = [...health.days, { date: "2026-12-14", steps: 9000 }, { date: "2026-12-20", steps: 9000 }];
  await serveHealth(page, health);
  await page.goto("/#/activity");
  await expect(card(page)).toContainText("Dec 8 – Jan 4");
  await expect(card(page).locator("tbody tr")).toHaveCount(5);
  await expect(card(page).locator("tbody tr th")).not.toContainText(["Training"]);
});

test("has no card without health data", async ({ page }) => {
  await serveSynced(page, syncedEndingDaysAgo(0));
  await serveHealth(page, null);
  await page.goto("/#/activity");
  await expect(page.getByText("npm run health")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
});

test("gives the year when the export is from an earlier year", async ({ page }) => {
  const health = readHealthSample();
  health.source = "apple-health";
  health.export_date = "2025-11-13";
  health.days = health.days.filter((d) => d.date <= health.export_date);
  await serveSynced(page, syncedEndingDaysAgo(0));
  await serveHealth(page, health);
  await page.goto("/#/activity");
  await expect(card(page).locator(".box-head")).toContainText("Oct 16 – Nov 12, 2025");
  await expect(card(page).locator("caption")).toContainText("Oct 16 – Nov 12, 2025");
});
