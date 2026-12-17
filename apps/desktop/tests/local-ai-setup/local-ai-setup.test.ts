import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildHardwareRecommendation,
  checkDiskSpaceForDownload,
  compareSemverLoose,
  RECOMMENDED_MIN_STRATA_VERSION,
} from "../../src/local-ai-setup/local-ai-setup-contract.js";

const tempUserData = mkdtempSync(join(tmpdir(), "chibi-local-ai-setup-test-"));

const electronMock = `data:text/javascript,${encodeURIComponent(`
  export const app = { getPath: () => ${JSON.stringify(tempUserData)}, getAppPath: () => process.cwd(), getVersion: () => "0.1.0" };
  export const BrowserWindow = class { static getAllWindows() { return []; } };
  export const clipboard = { readText: () => "", writeText: () => {} };
  export const dialog = {};
  export const globalShortcut = { register: () => true, unregister: () => {} };
  export const ipcMain = { handle: () => {}, removeHandler: () => {}, on: () => {}, off: () => {} };
  export const Menu = {};
  export const nativeImage = { createEmpty: () => ({}) };
  export const nativeTheme = { shouldUseDarkColors: false, on: () => {} };
  export const net = {};
  export const Notification = class {};
  export const powerMonitor = { on: () => {} };
  export const protocol = {};
  export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (v) => Buffer.from(v), decryptString: (b) => b.toString("utf8") };
  export const screen = { getAllDisplays: () => [], getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) };
  export const session = { defaultSession: { webRequest: { onHeadersReceived: () => {} } } };
  export const shell = { openPath: async () => "" };
  export const systemPreferences = { isTrustedAccessibilityClient: () => false };
  export const Tray = class {};
  export default { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, safeStorage, screen, session, shell, systemPreferences, Tray };
`)}`;

register(`data:text/javascript,${encodeURIComponent(`
  export async function resolve(specifier, context, nextResolve) {
    if (specifier === "electron") return { url: ${JSON.stringify(electronMock)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);

const {
  detectRunningLocalServices,
  LocalAiSetupService,
} = await import("../../src/local-ai-setup/local-ai-setup-service.js");
const { initializeAppState, releaseStartupInstallLock } = await import("../../src/state/state-store.js");

test("buildHardwareRecommendation selects Strata SQ-10/SQ-15 or Ollama Ministral 3 / Qwen 3.5 accurately", () => {
  // RTX 3050 6 GB + 30 GB RAM -> Strata SQ-10 default, SQ-15 also offered (>= 28 GB RAM).
  const rtx30 = buildHardwareRecommendation({
    gpuName: "NVIDIA GeForce RTX 3050",
    gpuVendor: "nvidia",
    vramGb: 6,
    ramGb: 30,
    freeDiskGb: 80,
    targetDrive: "C:\\",
  });
  assert.equal(rtx30.recommendedEngine, "strata");
  assert.equal(rtx30.recommendedModelId, "strata-inkling-sq10");
  assert.equal(rtx30.options.some((o) => o.id === "strata-inkling-sq15"), true);
  assert.match(rtx30.reason, /8 tokens\/s/);

  // RTX 3050 6 GB + 24 GB RAM -> Strata SQ-10 default, SQ-15 excluded (< 28 GB RAM).
  const rtx24 = buildHardwareRecommendation({
    gpuName: "NVIDIA GeForce RTX 3050",
    gpuVendor: "nvidia",
    vramGb: 6,
    ramGb: 24,
    freeDiskGb: 80,
    targetDrive: "C:\\",
  });
  assert.equal(rtx24.recommendedEngine, "strata");
  assert.equal(rtx24.recommendedModelId, "strata-inkling-sq10");
  assert.equal(rtx24.options.some((o) => o.id === "strata-inkling-sq15"), false);

  // Standard 16 GB laptop -> Ollama Ministral 3 3B default.
  const laptop16 = buildHardwareRecommendation({
    gpuName: "Intel Iris Xe Graphics",
    gpuVendor: "intel",
    vramGb: null,
    ramGb: 16,
    freeDiskGb: 40,
    targetDrive: "C:\\",
  });
  assert.equal(laptop16.recommendedEngine, "ollama");
  assert.equal(laptop16.recommendedModelId, "ollama-ministral-3-3b");
  assert.equal(laptop16.options.some((o) => o.modelTag === "qwen3.5:2b"), true);
  assert.equal(laptop16.options.some((o) => o.modelTag === "qwen3.5:4b"), true);

  // Light 8 GB laptop -> Ollama Qwen 3.5 2B default.
  const laptop8 = buildHardwareRecommendation({
    gpuName: "AMD Radeon Graphics",
    gpuVendor: "amd",
    vramGb: null,
    ramGb: 8,
    freeDiskGb: 20,
    targetDrive: "C:\\",
  });
  assert.equal(laptop8.recommendedEngine, "ollama");
  assert.equal(laptop8.recommendedModelId, "ollama-qwen35-2b");
});

test("disk space margin check and Strata version comparison work accurately", () => {
  assert.equal(checkDiskSpaceForDownload(10, 3.0).ok, true);
  const tight = checkDiskSpaceForDownload(2.5, 3.0);
  assert.equal(tight.ok, false);
  assert.equal(tight.requiredWithMarginGb, 3.8);
  assert.equal(tight.missingGb, 1.3);

  assert.ok(compareSemverLoose("0.2.18", RECOMMENDED_MIN_STRATA_VERSION) < 0);
  assert.equal(compareSemverLoose("0.2.31", RECOMMENDED_MIN_STRATA_VERSION), 0);
  assert.ok(compareSemverLoose("0.2.35", RECOMMENDED_MIN_STRATA_VERSION) > 0);
});

test("detectRunningLocalServices detects Strata, Ollama, and LM Studio in parallel", async () => {
  const services = await detectRunningLocalServices(async (input) => {
    const url = String(input);
    if (url === "http://127.0.0.1:8080/health") return new Response("ok", { status: 200 });
    if (url === "http://127.0.0.1:8080/v1/models") {
      return Response.json({ data: [{ id: "inkling-2-mini-sq-15" }] });
    }
    if (url === "http://127.0.0.1:11434/api/tags") {
      return Response.json({ models: [{ name: "ministral-3:3b" }] });
    }
    if (url === "http://127.0.0.1:1234/v1/models") {
      throw new Error("ECONNREFUSED");
    }
    return new Response("not found", { status: 404 });
  });

  assert.equal(services.length, 2);
  assert.equal(services[0]?.engine, "strata");
  assert.deepEqual(services[0]?.models, ["inkling-2-mini-sq-15"]);
  assert.equal(services[1]?.engine, "ollama");
  assert.deepEqual(services[1]?.models, ["ministral-3:3b"]);
});

test("LocalAiSetupService reports insufficient disk space and notifies Chibi error cloud on failure", async (t) => {
  initializeAppState();
  t.after(() => {
    releaseStartupInstallLock();
    rmSync(tempUserData, { recursive: true, force: true });
  });

  const errorClouds: string[] = [];
  const service = new LocalAiSetupService({
    fetchImpl: async (input) => {
      if (String(input) === "http://192.168.1.50:8080/v1/models") {
        return Response.json({ data: [{ id: "inkling-2-mini-sq-15" }] });
      }
      throw new Error("offline");
    },
    detectHardware: async () => ({
      gpuName: "Intel Iris Xe",
      gpuVendor: "intel",
      vramGb: null,
      ramGb: 16,
      freeDiskGb: 1.5,
      targetDrive: "C:\\",
    }),
    detectInstalledClis: async () => ({ winget: true, ollama: true, strata: false }),
    onNotifyErrorCloud: (msg) => errorClouds.push(msg),
  });

  const remoteCheck = await service.testRemoteServer("http://192.168.1.50:8080/v1");
  assert.equal(remoteCheck.ok, true);
  assert.deepEqual(remoteCheck.models, ["inkling-2-mini-sq-15"]);

  const failed = await service.startInstallAndConfigure({
    engine: "ollama",
    modelTag: "ministral-3:3b",
    expectedSizeGb: 3.0,
  });
  assert.equal(failed.phase, "error");
  assert.match(failed.error ?? "", /Espacio insuficiente/);
  assert.equal(errorClouds.length, 1);
  assert.match(errorClouds[0] ?? "", /Espacio insuficiente/);
});
