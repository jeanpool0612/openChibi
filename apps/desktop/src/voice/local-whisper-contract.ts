/**
 * Pure contract and catalog for local speech-to-text powered by whisper.cpp.
 * Zero Node or Electron imports so renderer and unit tests can import directly.
 */

export const LOCAL_WHISPER_PORT = 8178;
export const LOCAL_WHISPER_HOST = "127.0.0.1";
export const LOCAL_WHISPER_BASE_URL = `http://${LOCAL_WHISPER_HOST}:${LOCAL_WHISPER_PORT}/v1`;
export const LOCAL_WHISPER_HEALTH_URL = `http://${LOCAL_WHISPER_HOST}:${LOCAL_WHISPER_PORT}/`;
export const LOCAL_WHISPER_PROVIDER_ID = "local-whisper-cpp";

export type LocalWhisperModelId = "small-q5_1" | "base-q5_1";
export type LocalWhisperBackend = "cuda" | "cpu";

export type LocalWhisperModelOption = {
  readonly id: LocalWhisperModelId;
  readonly label: string;
  readonly fileName: string;
  readonly modelSizeMb: number;
  readonly downloadUrl: string;
  readonly description: string;
  readonly recommended?: boolean;
};

export const LOCAL_WHISPER_CPU_BINARY_MB = 25;
export const LOCAL_WHISPER_CUDA_BINARY_MB = 360;

export const LOCAL_WHISPER_MODELS: readonly LocalWhisperModelOption[] = [
  {
    id: "small-q5_1",
    label: "Whisper Small (recomendado)",
    fileName: "ggml-small-q5_1.bin",
    modelSizeMb: 190,
    downloadUrl: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
    description: "Muy buena precisión en español, comandos naturales y nombres propios.",
    recommended: true,
  },
  {
    id: "base-q5_1",
    label: "Whisper Base (ligero)",
    fileName: "ggml-base-q5_1.bin",
    modelSizeMb: 60,
    downloadUrl: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin",
    description: "Más ligero y rápido para portátiles con poco espacio o solo CPU.",
  },
];

export function getLocalWhisperModel(id: string): LocalWhisperModelOption {
  return LOCAL_WHISPER_MODELS.find((item) => item.id === id) ?? LOCAL_WHISPER_MODELS[0]!;
}

export function estimateWhisperInstallMb(
  modelId: LocalWhisperModelId,
  backend: LocalWhisperBackend,
  binaryAlreadyInstalled: boolean,
): number {
  const model = getLocalWhisperModel(modelId);
  const binaryMb = binaryAlreadyInstalled
    ? 0
    : backend === "cuda"
      ? LOCAL_WHISPER_CUDA_BINARY_MB
      : LOCAL_WHISPER_CPU_BINARY_MB;
  return model.modelSizeMb + binaryMb;
}

export type WhisperDiskSpaceCheck = {
  readonly ok: boolean;
  readonly requiredMb: number;
  readonly freeDiskMb: number;
  readonly deficitMb: number;
};

/** Require 1.25× headroom (at least +150 MB) for archive extraction and atomic swap. */
export function checkDiskSpaceForWhisper(freeDiskGb: number, expectedMb: number): WhisperDiskSpaceCheck {
  const freeDiskMb = Math.max(0, Math.round(freeDiskGb * 1024));
  const requiredMb = Math.max(expectedMb + 150, Math.ceil(expectedMb * 1.25));
  const deficitMb = Math.max(0, requiredMb - freeDiskMb);
  return {
    ok: freeDiskMb >= requiredMb,
    requiredMb,
    freeDiskMb,
    deficitMb,
  };
}

export type WhisperReleaseAsset = {
  readonly name: string;
  readonly browser_download_url: string;
  readonly size?: number;
};

export type SelectedWhisperAsset = {
  readonly backend: LocalWhisperBackend;
  readonly name: string;
  readonly url: string;
  readonly sizeMb: number;
};

/**
 * Pick the best official Windows x64 zip from ggml-org/whisper.cpp GitHub Releases.
 * Prefers CUDA (cuBLAS) when an NVIDIA GPU is available, otherwise CPU x64.
 */
export function selectWhisperReleaseAsset(
  assets: readonly WhisperReleaseAsset[],
  preferCuda: boolean,
): SelectedWhisperAsset | null {
  const winZips = assets.filter(
    (asset) => /\.zip$/i.test(asset.name) && /x64/i.test(asset.name) && !/arm64|win32/i.test(asset.name),
  );
  if (winZips.length === 0) return null;

  if (preferCuda) {
    const cudaZip = winZips.find((asset) => /cublas-12/i.test(asset.name))
      ?? winZips.find((asset) => /cublas/i.test(asset.name))
      ?? winZips.find((asset) => /cuda/i.test(asset.name));
    if (cudaZip) {
      return {
        backend: "cuda",
        name: cudaZip.name,
        url: cudaZip.browser_download_url,
        sizeMb: cudaZip.size ? Math.max(1, Math.round(cudaZip.size / (1024 * 1024))) : LOCAL_WHISPER_CUDA_BINARY_MB,
      };
    }
  }

  const cpuZip = winZips.find((asset) => /^whisper-bin-x64\.zip$/i.test(asset.name))
    ?? winZips.find((asset) => !/cublas|cuda/i.test(asset.name))
    ?? winZips[0]!;

  return {
    backend: /cublas|cuda/i.test(cpuZip.name) ? "cuda" : "cpu",
    name: cpuZip.name,
    url: cpuZip.browser_download_url,
    sizeMb: cpuZip.size ? Math.max(1, Math.round(cpuZip.size / (1024 * 1024))) : LOCAL_WHISPER_CPU_BINARY_MB,
  };
}

export type LocalWhisperProbeResult = {
  readonly installed: boolean;
  readonly binaryInstalled: boolean;
  readonly running: boolean;
  readonly providerConfigured: boolean;
  readonly installedModelId: LocalWhisperModelId | null;
  readonly installedBackend: LocalWhisperBackend | null;
  readonly recommendedBackend: LocalWhisperBackend;
  readonly hasNvidiaGpu: boolean;
  readonly gpuName: string;
  readonly freeDiskGb: number;
  readonly targetDrive: string;
  readonly endpointUrl: string;
  readonly models: readonly LocalWhisperModelOption[];
};

export type LocalWhisperInstallInput = {
  readonly modelId: LocalWhisperModelId;
  readonly backend?: LocalWhisperBackend;
};

export type LocalWhisperProgressPhase =
  | "idle"
  | "checking-space"
  | "downloading-binary"
  | "extracting-binary"
  | "downloading-model"
  | "starting-server"
  | "configuring"
  | "done"
  | "cancelled"
  | "error";

export type LocalWhisperProgress = {
  readonly phase: LocalWhisperProgressPhase;
  readonly percent: number | null;
  readonly message: string;
  readonly detail?: string;
  readonly downloadedBytes?: number;
  readonly totalBytes?: number;
  readonly error?: string;
  readonly modelId?: LocalWhisperModelId;
  readonly backend?: LocalWhisperBackend;
};
