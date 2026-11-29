import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { blockPublicPersonalData, HEALTH_DATA_FILE, healthOutFile, serveJsonFile, servePersonalData, SYNCED_DATA_FILE } from "./personal-data.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

describe("SYNCED_DATA_FILE", () => {
  it("points at data/hevy.json in the repo, wherever the server is started from", () => {
    expect(SYNCED_DATA_FILE).toBe(resolve(repoRoot, "data/hevy.json"));
  });
});

describe("HEALTH_DATA_FILE", () => {
  it("points at data/health.json in the repo, wherever the server is started from", () => {
    expect(HEALTH_DATA_FILE).toBe(resolve(repoRoot, "data/health.json"));
  });
});

describe("healthOutFile", () => {
  it("uses HEALTH_OUT when it is set", () => {
    expect(healthOutFile({ HEALTH_OUT: "/tmp/x/health.json" })).toBe("/tmp/x/health.json");
  });
  it("falls back to data/health.json when HEALTH_OUT is unset or empty", () => {
    expect(healthOutFile({})).toBe(HEALTH_DATA_FILE);
    expect(healthOutFile({ HEALTH_OUT: "" })).toBe(HEALTH_DATA_FILE);
  });
});

describe("servePersonalData", () => {
  it("mounts a middleware for each personal file", () => {
    const mounted: string[] = [];
    const configure = servePersonalData().configureServer as (s: unknown) => void;
    configure({ middlewares: { use: (path: string) => mounted.push(path) } });
    expect(mounted).toEqual(["/data/hevy.json", "/data/health.json"]);
  });
});

describe("serveJsonFile", () => {
  const call = async (file: string) => {
    const headers: Record<string, string> = {};
    let body: unknown;
    let nexted = false;
    const res = { setHeader: (k: string, v: string) => (headers[k] = v), end: (b: unknown) => (body = b) };
    await serveJsonFile(file)({}, res as never, () => (nexted = true));
    return { headers, body, nexted };
  };

  it("serves the file as JSON", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hevy-viz-serve-"));
    try {
      await writeFile(join(dir, "h.json"), '{"a":1}');
      const { headers, body, nexted } = await call(join(dir, "h.json"));
      expect(headers["content-type"]).toBe("application/json");
      expect(String(body)).toBe('{"a":1}');
      expect(nexted).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("falls through when the file is missing", async () => {
    expect((await call("/nonexistent/health.json")).nexted).toBe(true);
  });
});

describe("blockPublicPersonalData", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "hevy-viz-guard-"));
    await writeFile(join(root, "index.html"), "<!doctype html><title>t</title>");
    await mkdir(join(root, "public/data"), { recursive: true });
    await writeFile(join(root, "public/data/sample.json"), "{}");
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const runBuild = () =>
    build({
      root,
      configFile: false,
      logLevel: "silent",
      plugins: [blockPublicPersonalData()],
      build: { outDir: join(root, "dist"), write: false },
    });

  it("lets a build without public/data/hevy.json through", async () => {
    await expect(runBuild()).resolves.toBeDefined();
  });

  it("fails the build when public/data/hevy.json exists", async () => {
    await writeFile(join(root, "public/data/hevy.json"), "{}");
    await expect(runBuild()).rejects.toThrow(/public\/data\/hevy\.json/);
  });

  it("fails the build when public/data/health.json exists, and says where it belongs", async () => {
    await writeFile(join(root, "public/data/health.json"), "{}");
    await expect(runBuild()).rejects.toThrow(/public\/data\/health\.json.*data\/health\.json/s);
  });
});
