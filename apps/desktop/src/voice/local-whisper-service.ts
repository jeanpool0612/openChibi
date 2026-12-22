import { execFile, spawn, type ChildProcess } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { join, parse } from "node:path";
import { promisify } from "node:util";

import { detectSystemHardware } from "../local-ai-setup/local-ai-setup-service.js";
import { debug, info, warn } from "../shared/logger.js";
import {
  createProviderProfile,
  getPluginPlatformSettings,
  selectProviderProfile,
  updatePluginPlatformSettings,
  updateProviderProfile,
} from "../state/plugin-platform-settings.js";
import { getAppStateSnapshot } from "../state/state-store.js";
import { updatePreferences } from "../state/preferences-state.js";
import {
  checkDiskSpaceForWhisper,
  estimateWhisperInstallMb,
  getLocalWhisperModel,
  LOCAL_WHISPER_BASE_URL,
  LOCAL_WHISPER_HEALTH_URL,
  LOCAL_WHISPER_HOST,
  LOCAL_WHISPER_MODELS,
  LOCAL_WHISPER_PORT,
  LOCAL_WHISPER_PROVIDER_ID,
  selectWhisperReleaseAsset,
  type LocalWhisperBackend,
  type LocalWhisperInstallInput,
  type LocalWhisperModelId,
  type LocalWhisperProbeResult,
  type LocalWhisperProgress,
  type SelectedWhisperAsset,
  type WhisperReleaseAsset,
} from "./local-whisper-contract.js";

const execFileAsync = promisify(execFile);

const WHISPER_RELEASES_API = "https://api.github.com/repos/ggml-org/whisper.cpp/releases/latest";
const FALLBACK_WHISPER_RELEASE_TAG = "v1.7.6";
const FALLBACK_ASSETS: Record<LocalWhisperBackend, SelectedWhisperAsset> = {
  cpu: {
    backend: "cpu",
    name: "whisper-bin-x64.zip",
    url: `https://github.com/ggml-org/whisper.cpp/releases/download/${FALLBACK_WHISPER_RELEASE_TAG}/whisper-bin-x64.zip`,
    sizeMb: 25,
  },
  cuda: {
    backend: "cuda",
    name: "whisper-cublas-12.4.0-bin-x64.zip",
    url: `https://github.com/ggml-org/whisper.cpp/releases/download/${FALLBACK_WHISPER_RELEASE_TAG}/whisper-cublas-12.4.0-bin-x64.zip`,
    sizeMb: 360,
  },
};

type WhisperInstallMeta = {
  readonly backend: LocalWhisperBackend;
  readonly modelId: LocalWhisperModelId;
  readonly binaryRelPath?: string;
  readonly releaseTag?: string;
  readonly installedAt: number;
};

export interface LocalWhisperServiceDeps {
  readonly dataDir: string;
  readonly fetchImpl?: typeof fetch;
  readonly onProgress?: (progress: LocalWhisperProgress) => void;
  readonly onConfigured?: () => void;
  readonly detectHardware?: typeof detectSystemHardware;
}

function findFileRecursive(rootDir: string, targetFileName: string, maxDepth = 4): string | null {
  if (!existsSync(rootDir) || maxDepth < 0) return null;
  const targetLower = targetFileName.toLowerCase();
  try {
    const entries = readdirSync(rootDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase() === targetLower) {
        return join(rootDir, entry.name);
      }
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const nested = findFileRecursive(join(rootDir, entry.name), targetFileName, maxDepth - 1);
        if (nested) return nested;
      }
    }
  } catch (error) {
    void error;
  }
  return null;
}

function freeDiskForPath(targetPath: string): { readonly freeDiskGb: number; readonly targetDrive: string } {
  const root = parse(targetPath).root || (process.platform === "win32" ? "C:\\" : "/");
  try {
    mkdirSync(targetPath, { recursive: true });
    const stat = statfsSync(targetPath);
    const bytes = Number(stat.bavail) * Number(stat.bsize);
    const gb = Math.round((bytes / (1024 ** 3)) * 10) / 10;
    return { freeDiskGb: Number.isFinite(gb) ? gb : 0, targetDrive: root };
  } catch (error) {
    void error;
    return { freeDiskGb: 0, targetDrive: root };
  }
}

export class LocalWhisperService {
  readonly #dataDir: string;
  readonly #fetch: typeof fetch;
  readonly #onProgress?: (progress: LocalWhisperProgress) => void;
  readonly #onConfigured?: () => void;
  readonly #detectHardware: typeof detectSystemHardware;

  #serverChild: ChildProcess | null = null;
  #serverStartPromise: Promise<void> | null = null;
  #installAbort: AbortController | null = null;
  #lastProgress: LocalWhisperProgress = { phase: "idle", percent: null, message: "" };

  constructor(deps: LocalWhisperServiceDeps) {
    this.#dataDir = deps.dataDir;
    this.#fetch = deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
    this.#onProgress = deps.onProgress;
    this.#onConfigured = deps.onConfigured;
    this.#detectHardware = deps.detectHardware ?? detectSystemHardware;
  }

  get whisperRootDir(): string {
    return join(this.#dataDir, "whisper");
  }

  get binDir(): string {
    return join(this.whisperRootDir, "bin");
  }

  get modelsDir(): string {
    return join(this.whisperRootDir, "models");
  }

  get metaPath(): string {
    return join(this.whisperRootDir, "meta.json");
  }

  getLastProgress(): LocalWhisperProgress {
    return this.#lastProgress;
  }

  #emit(progress: LocalWhisperProgress): LocalWhisperProgress {
    this.#lastProgress = progress;
    this.#onProgress?.(progress);
    return progress;
  }

  #readMeta(): WhisperInstallMeta | null {
    try {
      if (!existsSync(this.metaPath)) return null;
      const parsed = JSON.parse(readFileSync(this.metaPath, "utf8")) as Partial<WhisperInstallMeta>;
      if (
        (parsed.backend === "cuda" || parsed.backend === "cpu")
        && (parsed.modelId === "small-q5_1" || parsed.modelId === "base-q5_1")
      ) {
        return {
          backend: parsed.backend,
          modelId: parsed.modelId,
          binaryRelPath: typeof parsed.binaryRelPath === "string" ? parsed.binaryRelPath : undefined,
          releaseTag: typeof parsed.releaseTag === "string" ? parsed.releaseTag : undefined,
          installedAt: typeof parsed.installedAt === "number" ? parsed.installedAt : Date.now(),
        };
      }
    } catch (error) {
      void error;
    }
    return null;
  }

  #writeMeta(meta: WhisperInstallMeta): void {
    mkdirSync(this.whisperRootDir, { recursive: true });
    writeFileSync(this.metaPath, JSON.stringify(meta, null, 2), "utf8");
  }

  resolveServerBinaryPath(): string | null {
    const meta = this.#readMeta();
    if (meta?.binaryRelPath) {
      const candidate = join(this.binDir, meta.binaryRelPath);
      if (existsSync(candidate)) return candidate;
    }
    const exeName = process.platform === "win32" ? "whisper-server.exe" : "whisper-server";
    return findFileRecursive(this.binDir, exeName);
  }

  resolveInstalledModel(): { readonly modelId: LocalWhisperModelId; readonly path: string } | null {
    const meta = this.#readMeta();
    if (meta) {
      const option = getLocalWhisperModel(meta.modelId);
      const path = join(this.modelsDir, option.fileName);
      if (existsSync(path)) return { modelId: option.id, path };
    }
    for (const option of LOCAL_WHISPER_MODELS) {
      const path = join(this.modelsDir, option.fileName);
      if (existsSync(path)) return { modelId: option.id, path };
    }
    return null;
  }

  getQuickInstallInfo(): {
    readonly installed: boolean;
    readonly baseUrl: string;
    readonly installedModelId: LocalWhisperModelId | null;
  } {
    const binaryPath = this.resolveServerBinaryPath();
    const installedModel = this.resolveInstalledModel();
    return {
      installed: Boolean(binaryPath && installedModel),
      baseUrl: LOCAL_WHISPER_BASE_URL,
      installedModelId: installedModel?.modelId ?? null,
    };
  }

  async isServerHealthy(): Promise<boolean> {
    try {
      const response = await this.#fetch(LOCAL_WHISPER_HEALTH_URL, {
        method: "GET",
        signal: AbortSignal.timeout(1_500),
      });
      return response.ok || response.status === 404 || response.status === 405;
    } catch (error) {
      void error;
      return false;
    }
  }

  async probe(): Promise<LocalWhisperProbeResult> {
    const [hardware, running] = await Promise.all([
      this.#detectHardware().catch(() => ({
        gpuName: "GPU integrada / no detectada",
        gpuVendor: "unknown" as const,
        vramGb: null,
        ramGb: 8,
        freeDiskGb: 0,
        targetDrive: process.platform === "win32" ? "C:\\" : "/",
      })),
      this.isServerHealthy(),
    ]);
    const disk = freeDiskForPath(this.whisperRootDir);
    const binaryPath = this.resolveServerBinaryPath();
    const installedModel = this.resolveInstalledModel();
    const meta = this.#readMeta();
    const hasNvidiaGpu = hardware.gpuVendor === "nvidia";
    const recommendedBackend: LocalWhisperBackend = hasNvidiaGpu ? "cuda" : "cpu";

    let providerConfigured = false;
    try {
      const settings = getPluginPlatformSettings();
      const sttId = settings.selections.stt;
      providerConfigured = Boolean(
        sttId
        && settings.profiles[sttId]
        && (sttId === LOCAL_WHISPER_PROVIDER_ID || settings.profiles[sttId]?.baseUrl?.includes(`:${LOCAL_WHISPER_PORT}`)),
      );
    } catch (error) {
      void error;
    }

    return {
      installed: Boolean(binaryPath && installedModel),
      binaryInstalled: Boolean(binaryPath),
      running,
      providerConfigured,
      installedModelId: installedModel?.modelId ?? null,
      installedBackend: meta?.backend ?? (binaryPath ? "cpu" : null),
      recommendedBackend,
      hasNvidiaGpu,
      gpuName: hardware.gpuName,
      freeDiskGb: disk.freeDiskGb || hardware.freeDiskGb,
      targetDrive: disk.targetDrive || hardware.targetDrive,
      endpointUrl: LOCAL_WHISPER_BASE_URL,
      models: LOCAL_WHISPER_MODELS,
    };
  }

  async #resolveReleaseAsset(preferCuda: boolean, signal: AbortSignal): Promise<{ readonly asset: SelectedWhisperAsset; readonly tag?: string }> {
    try {
      const response = await this.#fetch(WHISPER_RELEASES_API, {
        method: "GET",
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "Chibi-Desk",
        },
        signal,
      });
      if (response.ok) {
        const json = (await response.json()) as { tag_name?: string; assets?: WhisperReleaseAsset[] };
        const selected = selectWhisperReleaseAsset(Array.isArray(json.assets) ? json.assets : [], preferCuda);
        if (selected) {
          return { asset: selected, tag: typeof json.tag_name === "string" ? json.tag_name : undefined };
        }
      }
    } catch (error) {
      if (signal.aborted) throw error;
      warn("voice", "whisper release lookup failed, using pinned fallback", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return {
      asset: preferCuda ? FALLBACK_ASSETS.cuda : FALLBACK_ASSETS.cpu,
      tag: FALLBACK_WHISPER_RELEASE_TAG,
    };
  }

  async #downloadFile(
    url: string,
    destinationPath: string,
    signal: AbortSignal,
    onChunk: (downloadedBytes: number, totalBytes: number | undefined) => void,
  ): Promise<void> {
    const partPath = `${destinationPath}.part`;
    mkdirSync(join(destinationPath, ".."), { recursive: true });
    const response = await this.#fetch(url, {
      method: "GET",
      headers: { "User-Agent": "Chibi-Desk" },
      redirect: "follow",
      signal,
    });
    if (!response.ok || !response.body) {
      throw new Error(`Descarga fallida (HTTP ${response.status}) para ${url}`);
    }
    const contentLengthHeader = response.headers.get("content-length");
    const totalBytes = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : undefined;
    const validTotal = totalBytes && Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : undefined;

    const writer = createWriteStream(partPath);
    let downloaded = 0;
    let lastEmit = 0;
    const reader = response.body.getReader();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (signal.aborted) {
          throw new Error("Instalación cancelada por el usuario.");
        }
        if (value) {
          downloaded += value.byteLength;
          await new Promise<void>((resolve, reject) => {
            writer.write(Buffer.from(value), (err) => (err ? reject(err) : resolve()));
          });
          const now = Date.now();
          if (now - lastEmit >= 160) {
            lastEmit = now;
            onChunk(downloaded, validTotal);
          }
        }
      }
      onChunk(downloaded, validTotal);
      await new Promise<void>((resolve, reject) => {
        writer.end((err?: Error | null) => (err ? reject(err) : resolve()));
      });
      renameSync(partPath, destinationPath);
    } catch (error) {
      writer.destroy();
      try {
        rmSync(partPath, { force: true });
      } catch (cleanupError) {
        void cleanupError;
      }
      throw error;
    }
  }

  async #extractZipWindows(zipPath: string, targetDir: string): Promise<void> {
    rmSync(targetDir, { recursive: true, force: true });
    mkdirSync(targetDir, { recursive: true });
    await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${targetDir.replace(/'/g, "''")}' -Force`,
      ],
      { timeout: 120_000, windowsHide: true },
    );
  }

  async install(input: LocalWhisperInstallInput): Promise<LocalWhisperProgress> {
    if (this.#installAbort) {
      throw new Error("Ya hay una instalación de voz en curso.");
    }
    const model = getLocalWhisperModel(input.modelId);
    const controller = new AbortController();
    this.#installAbort = controller;

    try {
      const probe = await this.probe();
      const targetBackend: LocalWhisperBackend = input.backend ?? probe.recommendedBackend;
      const needBinary = !probe.binaryInstalled || (probe.installedBackend !== null && probe.installedBackend !== targetBackend);
      const expectedMb = estimateWhisperInstallMb(model.id, targetBackend, !needBinary);

      this.#emit({
        phase: "checking-space",
        percent: 2,
        message: "Comprobando espacio libre en disco…",
        modelId: model.id,
        backend: targetBackend,
      });

      const space = checkDiskSpaceForWhisper(probe.freeDiskGb, expectedMb);
      if (!space.ok) {
        return this.#emit({
          phase: "error",
          percent: null,
          message: `Espacio insuficiente en ${probe.targetDrive}.`,
          error: `Se necesitan al menos ${space.requiredMb} MB libres y quedan ${space.freeDiskMb} MB (faltan ~${space.deficitMb} MB).`,
          modelId: model.id,
          backend: targetBackend,
        });
      }

      let effectiveBackend: LocalWhisperBackend = targetBackend;
      let releaseTag: string | undefined;

      if (needBinary) {
        await this.stopServer();
        this.#emit({
          phase: "downloading-binary",
          percent: 5,
          message: `Buscando motor whisper.cpp (${targetBackend === "cuda" ? "GPU NVIDIA" : "CPU"})…`,
          modelId: model.id,
          backend: targetBackend,
        });
        const { asset, tag } = await this.#resolveReleaseAsset(targetBackend === "cuda", controller.signal);
        effectiveBackend = asset.backend;
        releaseTag = tag;

        const tmpZip = join(this.whisperRootDir, "tmp", asset.name);
        await this.#downloadFile(asset.url, tmpZip, controller.signal, (downloadedBytes, totalBytes) => {
          const ratio = totalBytes ? Math.min(1, downloadedBytes / totalBytes) : 0;
          this.#emit({
            phase: "downloading-binary",
            percent: Math.round(5 + ratio * 38),
            message: `Descargando motor de voz (${asset.backend === "cuda" ? "GPU NVIDIA" : "CPU"})…`,
            detail: asset.name,
            downloadedBytes,
            totalBytes,
            modelId: model.id,
            backend: effectiveBackend,
          });
        });

        this.#emit({
          phase: "extracting-binary",
          percent: 45,
          message: "Extrayendo motor de reconocimiento local…",
          modelId: model.id,
          backend: effectiveBackend,
        });
        await this.#extractZipWindows(tmpZip, this.binDir);
        try {
          rmSync(tmpZip, { force: true });
        } catch (cleanupError) {
          void cleanupError;
        }
      }

      const binaryPath = this.resolveServerBinaryPath();
      if (!binaryPath) {
        throw new Error("No se encontró whisper-server.exe tras extraer el paquete de whisper.cpp.");
      }

      const modelPath = join(this.modelsDir, model.fileName);
      if (!existsSync(modelPath)) {
        this.#emit({
          phase: "downloading-model",
          percent: 48,
          message: `Descargando modelo ${model.label} (~${model.modelSizeMb} MB)…`,
          modelId: model.id,
          backend: effectiveBackend,
        });
        await this.#downloadFile(model.downloadUrl, modelPath, controller.signal, (downloadedBytes, totalBytes) => {
          const ratio = totalBytes ? Math.min(1, downloadedBytes / totalBytes) : 0;
          this.#emit({
            phase: "downloading-model",
            percent: Math.round(48 + ratio * 40),
            message: `Descargando modelo ${model.label}…`,
            detail: model.fileName,
            downloadedBytes,
            totalBytes,
            modelId: model.id,
            backend: effectiveBackend,
          });
        });
      }

      const relBin = binaryPath.startsWith(this.binDir)
        ? binaryPath.slice(this.binDir.length).replace(/^[/\\]+/, "")
        : undefined;
      this.#writeMeta({
        backend: effectiveBackend,
        modelId: model.id,
        binaryRelPath: relBin,
        releaseTag,
        installedAt: Date.now(),
      });

      this.#emit({
        phase: "starting-server",
        percent: 92,
        message: "Iniciando servidor local de voz en 127.0.0.1…",
        modelId: model.id,
        backend: effectiveBackend,
      });

      await this.restartServer();

      this.#emit({
        phase: "configuring",
        percent: 97,
        message: "Configurando Audición y micrófono de Chibi…",
        modelId: model.id,
        backend: effectiveBackend,
      });

      this.configureAssistantSttProvider(model.id);
      this.#onConfigured?.();

      return this.#emit({
        phase: "done",
        percent: 100,
        message: `¡Voz local lista! (${model.label} · ${effectiveBackend === "cuda" ? "GPU NVIDIA" : "CPU"})`,
        modelId: model.id,
        backend: effectiveBackend,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        return this.#emit({
          phase: "cancelled",
          percent: null,
          message: "Instalación cancelada.",
          modelId: model.id,
        });
      }
      const message = error instanceof Error ? error.message : String(error);
      warn("voice", "local whisper install failed", { error: message });
      return this.#emit({
        phase: "error",
        percent: null,
        message: "No se pudo completar la instalación de voz local.",
        error: message,
        modelId: model.id,
      });
    } finally {
      this.#installAbort = null;
    }
  }

  cancelInstall(): void {
    this.#installAbort?.abort();
  }

  configureAssistantSttProvider(modelId: LocalWhisperModelId): void {
    const model = getLocalWhisperModel(modelId);
    const settings = getPluginPlatformSettings();
    const label = `Whisper local (${model.id === "small-q5_1" ? "Small" : "Base"})`;
    if (settings.profiles[LOCAL_WHISPER_PROVIDER_ID]) {
      updateProviderProfile(LOCAL_WHISPER_PROVIDER_ID, {
        label,
        baseUrl: LOCAL_WHISPER_BASE_URL,
        model: model.id,
      });
    } else {
      createProviderProfile({
        id: LOCAL_WHISPER_PROVIDER_ID,
        label,
        adapter: "openai-compatible-transcription",
        baseUrl: LOCAL_WHISPER_BASE_URL,
        model: model.id,
      });
    }
    selectProviderProfile("stt", LOCAL_WHISPER_PROVIDER_ID);
    updatePluginPlatformSettings({ allowMicrophone: true });
    updatePreferences({ showTalkButton: true });
  }

  async ensureRunningForActiveStt(): Promise<void> {
    try {
      const settings = getPluginPlatformSettings();
      const sttId = settings.selections.stt;
      const profile = sttId ? settings.profiles[sttId] : null;
      const usesLocalWhisper = sttId === LOCAL_WHISPER_PROVIDER_ID
        || Boolean(profile?.baseUrl?.includes(`127.0.0.1:${LOCAL_WHISPER_PORT}`));
      if (!usesLocalWhisper) return;
      if (await this.isServerHealthy()) return;
      if (!this.resolveServerBinaryPath() || !this.resolveInstalledModel()) return;
      await this.startServer();
    } catch (error) {
      warn("voice", "local whisper auto-start failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async restartServer(): Promise<void> {
    await this.stopServer();
    await this.startServer();
  }

  async startServer(): Promise<void> {
    if (await this.isServerHealthy()) return;
    if (this.#serverStartPromise) return this.#serverStartPromise;

    this.#serverStartPromise = this.#doStartServer().finally(() => {
      this.#serverStartPromise = null;
    });
    return this.#serverStartPromise;
  }

  async #doStartServer(): Promise<void> {
    const binaryPath = this.resolveServerBinaryPath();
    const model = this.resolveInstalledModel();
    if (!binaryPath || !model) {
      throw new Error("Whisper local no está instalado todavía.");
    }

    let language = "es";
    try {
      const prefLang = getAppStateSnapshot().preferences.voiceInputLanguage;
      if (prefLang === "es" || prefLang === "en" || prefLang === "auto") {
        language = prefLang;
      }
    } catch (error) {
      void error;
    }

    const args = [
      "--model", model.path,
      "--host", LOCAL_WHISPER_HOST,
      "--port", String(LOCAL_WHISPER_PORT),
      "--inference-path", "/v1/audio/transcriptions",
      "--language", language,
    ];

    info("voice", "starting local whisper-server", { binaryPath, modelId: model.modelId, language });
    const child = spawn(binaryPath, args, {
      cwd: join(binaryPath, ".."),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.#serverChild = child;

    let earlyExitError: string | null = null;
    let stderrTail = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderrTail = `${stderrTail}${text}`.slice(-500);
      debug("voice", "whisper-server stderr", { line: text.trim().slice(0, 200) });
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      debug("voice", "whisper-server stdout", { line: chunk.toString("utf8").trim().slice(0, 200) });
    });
    child.once("exit", (code, signal) => {
      if (this.#serverChild === child) this.#serverChild = null;
      earlyExitError = `whisper-server terminó inesperadamente (código ${code ?? signal ?? "desconocido"}). ${stderrTail.trim()}`.trim();
    });
    child.once("error", (err) => {
      if (this.#serverChild === child) this.#serverChild = null;
      earlyExitError = err.message;
    });

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (earlyExitError) {
        throw new Error(earlyExitError);
      }
      if (await this.isServerHealthy()) {
        info("voice", "local whisper-server ready", { port: LOCAL_WHISPER_PORT, modelId: model.modelId });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    await this.stopServer();
    throw new Error("whisper-server tardó demasiado en responder en 127.0.0.1:8178.");
  }

  async stopServer(): Promise<void> {
    const child = this.#serverChild;
    this.#serverChild = null;
    if (!child || child.killed) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      child.once("exit", done);
      try {
        child.kill();
      } catch (error) {
        void error;
        done();
      }
      setTimeout(done, 1_500);
    });
  }
}
