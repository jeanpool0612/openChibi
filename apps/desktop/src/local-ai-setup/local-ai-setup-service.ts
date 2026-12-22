import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, statfsSync } from "node:fs";
import { homedir, totalmem } from "node:os";
import { parse } from "node:path";
import { promisify } from "node:util";

import {
  buildHardwareRecommendation,
  checkDiskSpaceForDownload,
  compareSemverLoose,
  parseTailscaleStatusJson,
  RECOMMENDED_MIN_STRATA_VERSION,
  type DetectedLocalService,
  type HardwareProfile,
  type InstalledLocalAiClis,
  type LocalAiConnectInput,
  type LocalAiInstallInput,
  type LocalAiServerTestResult,
  type LocalAiSetupProbeResult,
  type LocalAiSetupProgress,
  type TailscaleStatusInfo,
} from "./local-ai-setup-contract.js";
import { debug, info, warn } from "../shared/logger.js";
import { hostSecretsOwner, providerSecretKey } from "../providers/provider-service.js";
import { getPluginHostCapabilitiesForUi } from "../plugins/plugin-host-capabilities.js";
import {
  getPluginPlatformSettings,
  saveProviderConfiguration,
} from "../state/plugin-platform-settings.js";
import { completeOnboarding, isOnboardingCompleted } from "../state/preferences-state.js";

const execFileAsync = promisify(execFile);
const probeTimeoutMs = 2_000;
const cliProbeTimeoutMs = 4_000;

export interface LocalAiSetupServiceDeps {
  readonly fetchImpl?: typeof fetch;
  readonly onProgress?: (progress: LocalAiSetupProgress) => void;
  readonly onProviderConfigured?: () => void;
  readonly onNotifyErrorCloud?: (message: string) => void;
  readonly detectHardware?: () => Promise<HardwareProfile>;
  readonly detectInstalledClis?: () => Promise<InstalledLocalAiClis>;
  readonly detectTailscale?: () => Promise<TailscaleStatusInfo>;
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function parseOpenAiModelIds(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  const ids: string[] = [];
  for (const item of data) {
    if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
      const id = (item as { id: string }).id.trim();
      if (id) ids.push(id);
    }
  }
  return ids;
}

function parseOllamaTagNames(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const models = (payload as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  const names: string[] = [];
  for (const item of models) {
    if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
      const name = (item as { name: string }).name.trim();
      if (name) names.push(name);
    }
  }
  return names;
}

export async function detectRunningLocalServices(
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<readonly DetectedLocalService[]> {
  const probes = await Promise.all([
    (async (): Promise<DetectedLocalService | null> => {
      try {
        const health = await fetchImpl("http://127.0.0.1:8080/health", {
          method: "GET",
          signal: AbortSignal.timeout(probeTimeoutMs),
        });
        if (!health.ok) return null;
        let models: string[] = [];
        try {
          const modelsRes = await fetchImpl("http://127.0.0.1:8080/v1/models", {
            method: "GET",
            signal: AbortSignal.timeout(probeTimeoutMs),
          });
          if (modelsRes.ok) models = parseOpenAiModelIds(await modelsRes.json());
        } catch (error) {
          void error;
        }
        return {
          engine: "strata",
          label: "Strata (localhost:8080)",
          baseUrl: "http://127.0.0.1:8080/v1",
          healthUrl: "http://127.0.0.1:8080/health",
          models,
        };
      } catch (error) {
        void error;
        return null;
      }
    })(),
    (async (): Promise<DetectedLocalService | null> => {
      try {
        const res = await fetchImpl("http://127.0.0.1:11434/api/tags", {
          method: "GET",
          signal: AbortSignal.timeout(probeTimeoutMs),
        });
        if (!res.ok) return null;
        const models = parseOllamaTagNames(await res.json());
        return {
          engine: "ollama",
          label: "Ollama (localhost:11434)",
          baseUrl: "http://127.0.0.1:11434/v1",
          healthUrl: "http://127.0.0.1:11434/api/tags",
          models,
        };
      } catch (error) {
        void error;
        return null;
      }
    })(),
    (async (): Promise<DetectedLocalService | null> => {
      try {
        const res = await fetchImpl("http://127.0.0.1:1234/v1/models", {
          method: "GET",
          signal: AbortSignal.timeout(probeTimeoutMs),
        });
        if (!res.ok) return null;
        const models = parseOpenAiModelIds(await res.json());
        return {
          engine: "lmstudio",
          label: "LM Studio (localhost:1234)",
          baseUrl: "http://127.0.0.1:1234/v1",
          healthUrl: "http://127.0.0.1:1234/v1/models",
          models,
        };
      } catch (error) {
        void error;
        return null;
      }
    })(),
  ]);

  return probes.filter((item): item is DetectedLocalService => item !== null);
}

function detectFreeDiskGb(): { readonly freeDiskGb: number; readonly targetDrive: string } {
  const home = homedir();
  const root = parse(home).root || (process.platform === "win32" ? "C:\\" : "/");
  try {
    const stat = statfsSync(home);
    const bytes = Number(stat.bavail) * Number(stat.bsize);
    const gb = Math.round((bytes / (1024 ** 3)) * 10) / 10;
    return { freeDiskGb: Number.isFinite(gb) ? gb : 0, targetDrive: root };
  } catch (error) {
    void error;
    return { freeDiskGb: 0, targetDrive: root };
  }
}

async function detectGpuWindows(): Promise<{
  readonly gpuName: string;
  readonly gpuVendor: HardwareProfile["gpuVendor"];
  readonly vramGb: number | null;
}> {
  // 1. Prefer nvidia-smi for exact NVIDIA VRAM (CIM AdapterRAM overflows 32-bit at 4 GB).
  try {
    const { stdout } = await execFileAsync(
      "nvidia-smi",
      ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
      { timeout: cliProbeTimeoutMs, windowsHide: true },
    );
    const firstLine = stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    if (firstLine) {
      const [rawName, rawMib] = firstLine.split(",").map((part) => part.trim());
      const mib = Number(rawMib);
      if (rawName) {
        return {
          gpuName: rawName,
          gpuVendor: "nvidia",
          vramGb: Number.isFinite(mib) && mib > 0 ? Math.round((mib / 1024) * 10) / 10 : null,
        };
      }
    }
  } catch (error) {
    void error;
  }

  // 2. Fallback to Windows CIM video controller query.
  if (process.platform === "win32") {
    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM | ConvertTo-Json -Compress",
        ],
        { timeout: cliProbeTimeoutMs, windowsHide: true },
      );
      const parsed: unknown = JSON.parse(stdout.trim() || "[]");
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const candidates = list
        .filter((entry): entry is { Name?: string; AdapterRAM?: number } => Boolean(entry && typeof entry === "object"))
        .map((entry) => ({
          name: String(entry.Name ?? "").trim(),
          vramBytes: typeof entry.AdapterRAM === "number" ? entry.AdapterRAM : 0,
        }))
        .filter((entry) => entry.name.length > 0);
      const picked = candidates.find((c) => /nvidia/i.test(c.name))
        ?? candidates.find((c) => /amd|radeon/i.test(c.name))
        ?? candidates[0];
      if (picked) {
        const lower = picked.name.toLowerCase();
        const gpuVendor: HardwareProfile["gpuVendor"] = lower.includes("nvidia")
          ? "nvidia"
          : lower.includes("amd") || lower.includes("radeon")
            ? "amd"
            : lower.includes("intel")
              ? "intel"
              : "unknown";
        const vramGb = picked.vramBytes > 0 ? Math.round((picked.vramBytes / (1024 ** 3)) * 10) / 10 : null;
        return { gpuName: picked.name, gpuVendor, vramGb };
      }
    } catch (error) {
      void error;
    }
  }

  return { gpuName: "GPU integrada / no detectada", gpuVendor: "unknown", vramGb: null };
}

export async function detectSystemHardware(): Promise<HardwareProfile> {
  const ramGb = Math.max(1, Math.round(totalmem() / (1024 ** 3)));
  const { freeDiskGb, targetDrive } = detectFreeDiskGb();
  const gpu = await detectGpuWindows();
  return {
    gpuName: gpu.gpuName,
    gpuVendor: gpu.gpuVendor,
    vramGb: gpu.vramGb,
    ramGb,
    freeDiskGb,
    targetDrive,
  };
}

async function commandExists(command: string): Promise<boolean> {
  const locator = process.platform === "win32" ? "where.exe" : "which";
  try {
    await execFileAsync(locator, [command], { timeout: cliProbeTimeoutMs, windowsHide: true });
    return true;
  } catch (error) {
    void error;
    return false;
  }
}

async function readStrataVersion(): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await execFileAsync("strata", ["--version"], {
      timeout: cliProbeTimeoutMs,
      windowsHide: true,
    });
    const combined = `${stdout} ${stderr}`.trim();
    const match = /(\d+\.\d+\.\d+)/.exec(combined);
    return match?.[1];
  } catch (error) {
    void error;
    return undefined;
  }
}

const TAILSCALE_PEER_PROBE_TIMEOUT_MS = 1_200;
const TAILSCALE_MAX_PROBED_PEERS = 4;

async function probeTailscalePeerAiServices(
  ip: string,
  hostName: string,
  fetchImpl: typeof fetch,
): Promise<readonly DetectedLocalService[]> {
  const results = await Promise.all([
    (async (): Promise<DetectedLocalService | null> => {
      try {
        const res = await fetchImpl(`http://${ip}:8080/health`, {
          method: "GET",
          signal: AbortSignal.timeout(TAILSCALE_PEER_PROBE_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        return {
          engine: "strata",
          label: `Strata en ${hostName} (${ip}:8080)`,
          baseUrl: `http://${ip}:8080/v1`,
          healthUrl: `http://${ip}:8080/health`,
          models: [],
        };
      } catch {
        return null;
      }
    })(),
    (async (): Promise<DetectedLocalService | null> => {
      try {
        const res = await fetchImpl(`http://${ip}:11434/api/tags`, {
          method: "GET",
          signal: AbortSignal.timeout(TAILSCALE_PEER_PROBE_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        const models = parseOllamaTagNames(await res.json().catch(() => null));
        return {
          engine: "ollama",
          label: `Ollama en ${hostName} (${ip}:11434)`,
          baseUrl: `http://${ip}:11434/v1`,
          healthUrl: `http://${ip}:11434/api/tags`,
          models,
        };
      } catch {
        return null;
      }
    })(),
  ]);
  return results.filter((entry): entry is DetectedLocalService => entry !== null);
}

function findTailscaleExecutable(): string | null {
  const candidates = process.platform === "win32"
    ? [
        "C:\\Program Files\\Tailscale\\tailscale.exe",
        "C:\\Program Files (x86)\\Tailscale\\tailscale.exe",
      ]
    : [
        "/usr/bin/tailscale",
        "/usr/local/bin/tailscale",
        "/opt/homebrew/bin/tailscale",
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
      ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export async function detectTailscaleStatus(
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<TailscaleStatusInfo> {
  const mockJson = process.env.OPENPETS_TAILSCALE_MOCK_JSON?.trim();
  if (mockJson) {
    return parseTailscaleStatusJson(mockJson);
  }

  let executable = findTailscaleExecutable();
  if (!executable && await commandExists("tailscale")) {
    executable = "tailscale";
  }
  if (!executable) {
    return { installed: false, connected: false, peers: [] };
  }

  let rawJson = "";
  try {
    const { stdout } = await execFileAsync(executable, ["status", "--json"], {
      timeout: 2_500,
      windowsHide: true,
    });
    rawJson = stdout;
  } catch {
    return { installed: true, connected: false, peers: [] };
  }

  const parsed = parseTailscaleStatusJson(rawJson);
  if (!parsed.connected || parsed.peers.length === 0) {
    return parsed;
  }

  const onlinePeers = parsed.peers.filter((peer) => peer.online).slice(0, TAILSCALE_MAX_PROBED_PEERS);
  const probedByIp = new Map<string, readonly DetectedLocalService[]>();
  await Promise.all(
    onlinePeers.map(async (peer) => {
      const detected = await probeTailscalePeerAiServices(peer.ip, peer.hostName, fetchImpl);
      if (detected.length > 0) probedByIp.set(peer.ip, detected);
    }),
  );

  return {
    ...parsed,
    peers: parsed.peers.map((peer) => ({
      ...peer,
      detectedServices: probedByIp.get(peer.ip) ?? [],
    })),
  };
}

export async function detectInstalledLocalAiClis(): Promise<InstalledLocalAiClis> {
  const [winget, ollama, strata] = await Promise.all([
    commandExists("winget"),
    commandExists("ollama"),
    commandExists("strata"),
  ]);
  const strataVersion = strata ? await readStrataVersion() : undefined;
  return {
    winget,
    ollama,
    strata,
    ...(strataVersion ? { strataVersion } : {}),
  };
}

function parseStrataPlanSizeGb(rawJson: string): number | null {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    const numericCandidates = [
      parsed.downloadBytes,
      parsed.download_bytes,
      parsed.totalBytes,
      parsed.total_bytes,
      parsed.sizeBytes,
      parsed.size_bytes,
      (parsed.download as Record<string, unknown> | undefined)?.bytes,
      (parsed.pack as Record<string, unknown> | undefined)?.sizeBytes,
    ];
    for (const candidate of numericCandidates) {
      if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
        return Math.round((candidate / (1024 ** 3)) * 10) / 10;
      }
    }
    const gbCandidates = [
      parsed.downloadGb,
      parsed.download_gb,
      parsed.sizeGb,
      parsed.size_gb,
    ];
    for (const candidate of gbCandidates) {
      if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
        return Math.round(candidate * 10) / 10;
      }
    }
  } catch (error) {
    void error;
  }
  return null;
}

export class LocalAiSetupService {
  readonly #fetchImpl: typeof fetch;
  readonly #onProgress: (progress: LocalAiSetupProgress) => void;
  readonly #onProviderConfigured?: () => void;
  readonly #onNotifyErrorCloud?: (message: string) => void;
  readonly #detectHardware: () => Promise<HardwareProfile>;
  readonly #detectClis: () => Promise<InstalledLocalAiClis>;
  readonly #detectTailscale: () => Promise<TailscaleStatusInfo>;

  #activeAbort: AbortController | null = null;
  #activeChild: ChildProcess | null = null;
  #pauseRequested = false;
  #cancelRequested = false;
  #lastProgress: LocalAiSetupProgress = { phase: "idle", percent: null, message: "" };

  constructor(deps: LocalAiSetupServiceDeps = {}) {
    this.#fetchImpl = deps.fetchImpl ?? globalThis.fetch;
    this.#onProgress = deps.onProgress ?? (() => undefined);
    this.#onProviderConfigured = deps.onProviderConfigured;
    this.#onNotifyErrorCloud = deps.onNotifyErrorCloud;
    this.#detectHardware = deps.detectHardware ?? detectSystemHardware;
    this.#detectClis = deps.detectInstalledClis ?? detectInstalledLocalAiClis;
    this.#detectTailscale = deps.detectTailscale ?? (() => detectTailscaleStatus(this.#fetchImpl));
  }

  getLastProgress(): LocalAiSetupProgress {
    return this.#lastProgress;
  }

  #emit(progress: LocalAiSetupProgress): void {
    this.#lastProgress = progress;
    this.#onProgress(progress);
  }

  async probeEnvironment(): Promise<LocalAiSetupProbeResult> {
    const [hardware, detectedServices, installedClis, tailscale] = await Promise.all([
      this.#detectHardware(),
      detectRunningLocalServices(this.#fetchImpl),
      this.#detectClis(),
      this.#detectTailscale().catch((): TailscaleStatusInfo => ({ installed: false, connected: false, peers: [] })),
    ]);
    const recommendation = buildHardwareRecommendation(hardware);
    const platform = getPluginPlatformSettings();
    const hasConfiguredBrain = Boolean(platform.selections.text && platform.profiles[platform.selections.text]);
    return {
      hardware,
      detectedServices,
      recommendation,
      installedClis,
      tailscale,
      hasConfiguredBrain,
      onboardingCompleted: isOnboardingCompleted(),
    };
  }

  async testRemoteServer(baseUrl: string, apiKey?: string): Promise<LocalAiServerTestResult> {
    const normalized = normalizeBaseUrl(baseUrl);
    if (!normalized) {
      return { ok: false, models: [], error: "Introduce una URL base válida (por ejemplo, http://192.168.1.50:8080/v1)." };
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(normalized);
    } catch (error) {
      void error;
      return { ok: false, models: [], error: "La URL no tiene un formato válido." };
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return { ok: false, models: [], error: "Solo se admiten URLs http:// o https://." };
    }
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (apiKey?.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;
      const response = await this.#fetchImpl(`${normalized}/models`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        return { ok: false, models: [], error: `El servidor respondió HTTP ${response.status}.` };
      }
      const models = parseOpenAiModelIds(await response.json());
      return { ok: true, models };
    } catch (error) {
      return {
        ok: false,
        models: [],
        error: error instanceof Error ? error.message : "No se pudo conectar con el servidor.",
      };
    }
  }

  async connectProvider(input: LocalAiConnectInput): Promise<{ readonly ok: true; readonly profileId: string }> {
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const model = input.model.trim();
    const label = input.label.trim() || "IA local";
    if (!baseUrl || !model) {
      throw new Error("Falta la URL base o el nombre del modelo.");
    }

    const platform = getPluginPlatformSettings();
    const preferredId = input.engine === "strata"
      ? "local-strata"
      : input.engine === "ollama"
        ? "local-ollama"
        : input.engine === "lmstudio"
          ? "local-lmstudio"
          : "local-custom-ai";
    const existing = platform.profiles[preferredId];
    const trimmedKey = input.apiKey?.trim();
    const hostCapabilities = getPluginHostCapabilitiesForUi();
    const credentials = hostCapabilities?.secretsStore;

    await saveProviderConfiguration(
      {
        isEditing: Boolean(existing),
        profileId: preferredId,
        payload: {
          id: preferredId,
          label,
          adapter: "openai-compatible-text",
          model,
          baseUrl,
          ...(trimmedKey ? { secretRef: preferredId } : {}),
        },
        activatedRoles: ["text"],
        deactivatedRoles: [],
        ...(trimmedKey ? { credentialValue: trimmedKey } : {}),
      },
      {
        get: async (secretRef) => credentials?.get(hostSecretsOwner, providerSecretKey(secretRef)),
        set: async (secretRef, value) => {
          if (credentials) await credentials.set(hostSecretsOwner, providerSecretKey(secretRef), value);
        },
        delete: async (secretRef) => {
          if (credentials) await credentials.delete(hostSecretsOwner, providerSecretKey(secretRef));
        },
      },
    );

    completeOnboarding();
    this.#onProviderConfigured?.();
    info("app", "local AI provider configured via setup wizard", { profileId: preferredId, model });
    return { ok: true, profileId: preferredId };
  }

  pauseInstall(): void {
    this.#pauseRequested = true;
    this.#activeAbort?.abort();
    if (this.#activeChild && !this.#activeChild.killed) {
      this.#activeChild.kill();
    }
  }

  cancelInstall(): void {
    this.#cancelRequested = true;
    this.#activeAbort?.abort();
    if (this.#activeChild && !this.#activeChild.killed) {
      this.#activeChild.kill();
    }
  }

  dismissSetup(failedReason?: string): void {
    completeOnboarding();
    if (failedReason?.trim()) {
      this.#onNotifyErrorCloud?.(`No se pudo configurar la IA local: ${failedReason.trim()}. Puedes repetir el asistente en Configuración.`);
    }
  }

  async startInstallAndConfigure(input: LocalAiInstallInput): Promise<LocalAiSetupProgress> {
    this.#pauseRequested = false;
    this.#cancelRequested = false;
    this.#activeAbort = new AbortController();

    const modelLabel = input.engine === "strata"
      ? `Strata · ${input.modelTag}`
      : `Ollama · ${input.modelTag}`;

    try {
      this.#emit({
        phase: "checking-space",
        engine: input.engine,
        modelLabel,
        percent: null,
        message: "Comprobando espacio libre en disco…",
      });

      const hardware = await this.#detectHardware();
      const clis = await this.#detectClis();

      let requiredSizeGb = input.expectedSizeGb;
      let strataVersionWarning: string | undefined;

      if (input.engine === "strata" && clis.strata) {
        const planSize = await this.#probeStrataPlanSizeGb(input.strataModel ?? "sq-10");
        if (planSize !== null) requiredSizeGb = planSize;
      }

      const space = checkDiskSpaceForDownload(hardware.freeDiskGb, requiredSizeGb);
      if (!space.ok) {
        const msg = `Espacio insuficiente en ${hardware.targetDrive}: necesitas ~${space.requiredWithMarginGb} GB libres (con margen) y hay ${hardware.freeDiskGb} GB. Faltan ${space.missingGb} GB.`;
        return this.#fail(input.engine, modelLabel, msg);
      }

      if (input.engine === "ollama") {
        await this.#runOllamaInstallFlow(input.modelTag, clis, modelLabel);
      } else {
        strataVersionWarning = await this.#runStrataInstallFlow(input, clis, modelLabel);
      }

      const doneState: LocalAiSetupProgress = {
        phase: "done",
        engine: input.engine,
        modelLabel,
        percent: 100,
        message: `¡Listo! Chibi ya está conectado a ${modelLabel}.`,
        ...(strataVersionWarning ? { strataVersionWarning } : {}),
        ...(input.engine === "strata"
          ? { nextLaunchHint: "Siguientes arranques: strata launch --preset Chibi --no-tui · Estado: strata launch --status" }
          : {}),
      };
      this.#emit(doneState);
      return doneState;
    } catch (error) {
      if (this.#pauseRequested) {
        const pausedState: LocalAiSetupProgress = {
          phase: "paused",
          engine: input.engine,
          modelLabel,
          percent: this.#lastProgress.percent,
          downloadedBytes: this.#lastProgress.downloadedBytes,
          totalBytes: this.#lastProgress.totalBytes,
          message: "Descarga en pausa. Puedes reanudar desde donde lo dejaste.",
        };
        this.#emit(pausedState);
        return pausedState;
      }
      if (this.#cancelRequested) {
        const cancelled: LocalAiSetupProgress = {
          phase: "idle",
          engine: input.engine,
          modelLabel,
          percent: null,
          message: "Instalación cancelada.",
        };
        this.#emit(cancelled);
        return cancelled;
      }
      const message = error instanceof Error ? error.message : String(error);
      warn("app", "local AI setup failed", { engine: input.engine, model: input.modelTag, error: message });
      return this.#fail(input.engine, modelLabel, message);
    } finally {
      this.#activeAbort = null;
      this.#activeChild = null;
    }
  }

  #fail(engine: "ollama" | "strata", modelLabel: string, message: string): LocalAiSetupProgress {
    const failed: LocalAiSetupProgress = {
      phase: "error",
      engine,
      modelLabel,
      percent: null,
      message: "No se pudo completar la configuración de IA local.",
      error: message,
    };
    this.#emit(failed);
    this.#onNotifyErrorCloud?.(`No se pudo configurar la IA local: ${message}`);
    return failed;
  }

  async #runCommand(command: string, args: readonly string[], onLine?: (line: string) => void): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const child = spawn(command, [...args], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      this.#activeChild = child;
      let output = "";
      const handleChunk = (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        output += text;
        if (onLine) {
          for (const line of text.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (trimmed) onLine(trimmed);
          }
        }
      };
      child.stdout?.on("data", handleChunk);
      child.stderr?.on("data", handleChunk);
      child.once("error", (err) => {
        this.#activeChild = null;
        reject(err);
      });
      child.once("close", (code) => {
        this.#activeChild = null;
        if (this.#pauseRequested || this.#cancelRequested) {
          reject(new Error("Operación interrumpida por el usuario."));
          return;
        }
        if (code === 0) resolve(output);
        else reject(new Error(`El comando "${command}" terminó con código ${code ?? -1}.`));
      });
    });
  }

  async #probeStrataPlanSizeGb(strataModel: "sq-10" | "sq-15"): Promise<number | null> {
    try {
      const { stdout } = await execFileAsync(
        "strata",
        ["launch", "--plan", "--family", "inkling-2-mini", "--model", strataModel, "--context", "32k", "--parallel", "1", "--output", "json"],
        { timeout: 10_000, windowsHide: true },
      );
      return parseStrataPlanSizeGb(stdout);
    } catch (error) {
      debug("app", "strata plan probe unavailable", { error: String(error) });
      return null;
    }
  }

  async #runOllamaInstallFlow(
    modelTag: string,
    clis: InstalledLocalAiClis,
    modelLabel: string,
  ): Promise<void> {
    if (!clis.ollama) {
      if (!clis.winget) {
        throw new Error("No se detectó winget en este equipo. Instala Ollama desde https://ollama.com y vuelve a pulsar Reintentar.");
      }
      this.#emit({
        phase: "installing-engine",
        engine: "ollama",
        modelLabel,
        percent: null,
        message: "Instalando Ollama con winget…",
      });
      await this.#runCommand(
        "winget",
        ["install", "-e", "--id", "Ollama.Ollama", "--accept-package-agreements", "--accept-source-agreements", "--silent"],
        (line) => {
          this.#emit({
            phase: "installing-engine",
            engine: "ollama",
            modelLabel,
            percent: null,
            message: "Instalando Ollama con winget…",
            detail: line.slice(0, 120),
          });
        },
      );
    }

    this.#emit({
      phase: "starting-engine",
      engine: "ollama",
      modelLabel,
      percent: null,
      message: "Comprobando servicio local de Ollama…",
    });

    const ollamaReady = await this.#ensureOllamaRunning();
    if (!ollamaReady) {
      throw new Error("Ollama está instalado pero su servicio en el puerto 11434 no respondió. Abre Ollama y pulsa Reintentar.");
    }

    this.#emit({
      phase: "downloading-model",
      engine: "ollama",
      modelLabel,
      percent: 0,
      message: `Descargando ${modelTag}…`,
    });

    const pullResponse = await this.#fetchImpl("http://127.0.0.1:11434/api/pull", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: modelTag, stream: true }),
      signal: this.#activeAbort?.signal,
    });
    if (!pullResponse.ok || !pullResponse.body) {
      throw new Error(`Ollama devolvió HTTP ${pullResponse.status} al descargar ${modelTag}.`);
    }

    const reader = pullResponse.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        let event: { status?: string; total?: number; completed?: number; error?: string };
        try {
          event = JSON.parse(line) as typeof event;
        } catch (error) {
          void error;
          continue;
        }
        if (event.error) {
          throw new Error(`Error de Ollama: ${event.error}`);
        }
        const total = typeof event.total === "number" && event.total > 0 ? event.total : undefined;
        const completed = typeof event.completed === "number" && event.completed >= 0 ? event.completed : undefined;
        const percent = total && completed !== undefined
          ? Math.min(100, Math.round((completed / total) * 100))
          : this.#lastProgress.percent;
        this.#emit({
          phase: "downloading-model",
          engine: "ollama",
          modelLabel,
          percent,
          ...(completed !== undefined ? { downloadedBytes: completed } : {}),
          ...(total !== undefined ? { totalBytes: total } : {}),
          message: `Descargando ${modelTag}…`,
          detail: event.status,
        });
      }
    }

    this.#emit({
      phase: "configuring",
      engine: "ollama",
      modelLabel,
      percent: 100,
      message: "Configurando proveedor de Chibi…",
    });

    await this.connectProvider({
      label: "Ollama (Local)",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: modelTag,
      engine: "ollama",
    });
  }

  async #ensureOllamaRunning(): Promise<boolean> {
    const check = async (): Promise<boolean> => {
      try {
        const res = await this.#fetchImpl("http://127.0.0.1:11434/api/tags", {
          signal: AbortSignal.timeout(1_500),
        });
        return res.ok;
      } catch (error) {
        void error;
        return false;
      }
    };
    if (await check()) return true;
    try {
      const child = spawn("ollama", ["serve"], { detached: true, stdio: "ignore", windowsHide: true });
      child.unref();
    } catch (error) {
      void error;
    }
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      if (this.#pauseRequested || this.#cancelRequested) return false;
      if (await check()) return true;
    }
    return false;
  }

  async #runStrataInstallFlow(
    input: LocalAiInstallInput,
    clis: InstalledLocalAiClis,
    modelLabel: string,
  ): Promise<string | undefined> {
    const strataModel = input.strataModel ?? "sq-10";
    if (!clis.strata) {
      if (!clis.winget) {
        throw new Error("No se detectó winget en este equipo. Instala Strata manualmente y vuelve a pulsar Reintentar.");
      }
      this.#emit({
        phase: "installing-engine",
        engine: "strata",
        modelLabel,
        percent: null,
        message: "Instalando Strata con winget…",
      });
      await this.#runCommand(
        "winget",
        ["install", "--id", "Niko1221.Strata", "--accept-package-agreements", "--accept-source-agreements", "--silent"],
        (line) => {
          this.#emit({
            phase: "installing-engine",
            engine: "strata",
            modelLabel,
            percent: null,
            message: "Instalando Strata con winget…",
            detail: line.slice(0, 120),
          });
        },
      );
    }

    const installedVersion = await readStrataVersion();
    const strataVersionWarning = installedVersion && compareSemverLoose(installedVersion, RECOMMENDED_MIN_STRATA_VERSION) < 0
      ? `winget instaló Strata v${installedVersion} (se recomienda ≥ v${RECOMMENDED_MIN_STRATA_VERSION}). Puedes actualizar Strata después si lo necesitas.`
      : undefined;

    this.#emit({
      phase: "downloading-model",
      engine: "strata",
      modelLabel,
      percent: 0,
      message: `Descargando y arrancando Strata (${strataModel})…`,
      ...(strataVersionWarning ? { strataVersionWarning } : {}),
    });

    const launchArgs = [
      "launch",
      "--family", "inkling-2-mini",
      "--model", strataModel,
      "--context", "32k",
      "--parallel", "1",
      "--vision", "cpu",
      "--access", "local",
      "--port", "8080",
      "--save-preset", "Chibi",
      "--yes",
      "--no-tui",
    ];

    await new Promise<void>((resolve, reject) => {
      const child = spawn("strata", launchArgs, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      this.#activeChild = child;
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearInterval(healthPoller);
        this.#activeChild = null;
        if (err) reject(err);
        else resolve();
      };

      const onLine = (chunk: Buffer) => {
        for (const raw of chunk.toString("utf8").split(/\r?\n/)) {
          const line = raw.trim();
          if (!line) continue;
          const pctMatch = /(\d{1,3}(?:\.\d+)?)%/.exec(line);
          const percent = pctMatch ? Math.min(99, Math.round(Number(pctMatch[1]))) : this.#lastProgress.percent;
          this.#emit({
            phase: "downloading-model",
            engine: "strata",
            modelLabel,
            percent,
            message: `Descargando y arrancando Strata (${strataModel})…`,
            detail: line.slice(0, 140),
            ...(strataVersionWarning ? { strataVersionWarning } : {}),
          });
        }
      };

      child.stdout?.on("data", onLine);
      child.stderr?.on("data", onLine);
      child.once("error", (err) => finish(err));
      child.once("close", (code) => {
        if (settled) return;
        if (this.#pauseRequested || this.#cancelRequested) {
          finish(new Error("Operación interrumpida por el usuario."));
          return;
        }
        if (code !== 0) {
          finish(new Error(`strata launch terminó con código ${code ?? -1}.`));
        }
      });

      const healthPoller = setInterval(() => {
        void (async () => {
          try {
            const res = await this.#fetchImpl("http://127.0.0.1:8080/health", {
              signal: AbortSignal.timeout(1_500),
            });
            if (res.ok) {
              // Keep Strata serving in the background once healthy.
              child.unref();
              finish();
            }
          } catch (error) {
            void error;
          }
        })();
      }, 2_000);
    });

    this.#emit({
      phase: "configuring",
      engine: "strata",
      modelLabel,
      percent: 100,
      message: "Configurando proveedor de Strata en Chibi…",
      ...(strataVersionWarning ? { strataVersionWarning } : {}),
    });

    let apiKey: string | undefined;
    try {
      const { stdout } = await execFileAsync("strata", ["launch", "--show-key", "--preset", "Chibi"], {
        timeout: cliProbeTimeoutMs,
        windowsHide: true,
      });
      const keyLine = stdout.trim().split(/\r?\n/).pop()?.trim();
      if (keyLine && keyLine.length >= 8 && !/\s/.test(keyLine)) {
        apiKey = keyLine;
      }
    } catch (error) {
      debug("app", "strata show-key not present or empty", { error: String(error) });
    }

    let resolvedModel = `inkling-2-mini-${strataModel}`;
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const res = await this.#fetchImpl("http://127.0.0.1:8080/v1/models", {
        headers,
        signal: AbortSignal.timeout(3_000),
      });
      if (res.ok) {
        const models = parseOpenAiModelIds(await res.json());
        if (models[0]) resolvedModel = models[0];
      }
    } catch (error) {
      void error;
    }

    await this.connectProvider({
      label: "Strata (Local)",
      baseUrl: "http://127.0.0.1:8080/v1",
      model: resolvedModel,
      ...(apiKey ? { apiKey } : {}),
      engine: "strata",
    });

    return strataVersionWarning;
  }
}
