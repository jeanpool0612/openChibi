export type LocalAiEngineKind = "strata" | "ollama" | "lmstudio";

export interface DetectedLocalService {
  readonly engine: LocalAiEngineKind;
  readonly label: string;
  readonly baseUrl: string;
  readonly healthUrl: string;
  readonly models: readonly string[];
  readonly version?: string;
}

export interface HardwareProfile {
  readonly gpuName: string;
  readonly gpuVendor: "nvidia" | "amd" | "intel" | "unknown";
  readonly vramGb: number | null;
  readonly ramGb: number;
  readonly freeDiskGb: number;
  readonly targetDrive: string;
}

export interface InstalledLocalAiClis {
  readonly winget: boolean;
  readonly ollama: boolean;
  readonly strata: boolean;
  readonly strataVersion?: string;
}

export interface RecommendedModelOption {
  readonly id: string;
  readonly engine: "ollama" | "strata";
  readonly modelTag: string;
  readonly strataModel?: "sq-10" | "sq-15";
  readonly label: string;
  readonly badge?: string;
  readonly sizeGb: number;
  readonly minRamGb: number;
  readonly estimatedSpeed: string;
  readonly description: string;
}

export interface LocalAiRecommendation {
  readonly recommendedEngine: "strata" | "ollama";
  readonly recommendedModelId: string;
  readonly reason: string;
  readonly options: readonly RecommendedModelOption[];
}

export interface TailscalePeerService {
  readonly hostName: string;
  readonly dnsName?: string;
  readonly ip: string;
  readonly online: boolean;
  readonly detectedServices: readonly DetectedLocalService[];
}

export interface TailscaleStatusInfo {
  readonly installed: boolean;
  readonly connected: boolean;
  readonly selfIp?: string;
  readonly selfHostName?: string;
  readonly peers: readonly TailscalePeerService[];
}

function pickTailscaleIpv4(ips: unknown): string | undefined {
  if (!Array.isArray(ips)) return undefined;
  const strings = ips.filter((entry): entry is string => typeof entry === "string");
  return strings.find((ip) => /^100\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip.trim()))?.trim();
}

export function parseTailscaleStatusJson(rawJson: string): TailscaleStatusInfo {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    const backendState = typeof parsed.BackendState === "string" ? parsed.BackendState : "";
    const connected = backendState === "Running";
    const selfRecord = parsed.Self && typeof parsed.Self === "object"
      ? (parsed.Self as Record<string, unknown>)
      : undefined;
    const selfIp = pickTailscaleIpv4(selfRecord?.TailscaleIPs);
    const selfHostName = typeof selfRecord?.HostName === "string" && selfRecord.HostName.trim()
      ? selfRecord.HostName.trim()
      : undefined;

    const peers: TailscalePeerService[] = [];
    const peerMap = parsed.Peer && typeof parsed.Peer === "object"
      ? (parsed.Peer as Record<string, unknown>)
      : undefined;
    if (peerMap) {
      for (const value of Object.values(peerMap)) {
        if (!value || typeof value !== "object") continue;
        const peer = value as Record<string, unknown>;
        const ip = pickTailscaleIpv4(peer.TailscaleIPs);
        if (!ip) continue;
        const hostName = (typeof peer.HostName === "string" && peer.HostName.trim())
          ? peer.HostName.trim()
          : ip;
        const dnsName = typeof peer.DNSName === "string" && peer.DNSName.trim()
          ? peer.DNSName.trim().replace(/\.$/, "")
          : undefined;
        peers.push({
          hostName,
          ...(dnsName ? { dnsName } : {}),
          ip,
          online: Boolean(peer.Online),
          detectedServices: [],
        });
      }
    }

    peers.sort((a, b) => Number(b.online) - Number(a.online) || a.hostName.localeCompare(b.hostName));

    return {
      installed: true,
      connected,
      ...(selfIp ? { selfIp } : {}),
      ...(selfHostName ? { selfHostName } : {}),
      peers,
    };
  } catch {
    return {
      installed: true,
      connected: false,
      peers: [],
    };
  }
}

export interface LocalAiSetupProbeResult {
  readonly hardware: HardwareProfile;
  readonly detectedServices: readonly DetectedLocalService[];
  readonly recommendation: LocalAiRecommendation;
  readonly installedClis: InstalledLocalAiClis;
  readonly tailscale?: TailscaleStatusInfo;
  readonly hasConfiguredBrain: boolean;
  readonly onboardingCompleted: boolean;
}

export interface LocalAiServerTestResult {
  readonly ok: boolean;
  readonly models: readonly string[];
  readonly error?: string;
}

export interface LocalAiConnectInput {
  readonly label: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly engine?: LocalAiEngineKind | "custom";
}

export interface LocalAiInstallInput {
  readonly engine: "ollama" | "strata";
  readonly modelTag: string;
  readonly strataModel?: "sq-10" | "sq-15";
  readonly expectedSizeGb: number;
}

export type LocalAiSetupPhase =
  | "idle"
  | "checking-space"
  | "installing-engine"
  | "starting-engine"
  | "downloading-model"
  | "configuring"
  | "done"
  | "paused"
  | "error";

export interface LocalAiSetupProgress {
  readonly phase: LocalAiSetupPhase;
  readonly engine?: "ollama" | "strata";
  readonly modelLabel?: string;
  readonly percent: number | null;
  readonly downloadedBytes?: number;
  readonly totalBytes?: number;
  readonly message: string;
  readonly detail?: string;
  readonly strataVersionWarning?: string;
  readonly nextLaunchHint?: string;
  readonly error?: string;
}

export const RECOMMENDED_MIN_STRATA_VERSION = "0.2.31";
export const DISK_SPACE_SAFETY_MARGIN = 1.25;

export const LOCAL_AI_MODEL_CATALOG: readonly RecommendedModelOption[] = [
  {
    id: "ollama-ministral-3-3b",
    engine: "ollama",
    modelTag: "ministral-3:3b",
    label: "Ministral 3 3B",
    badge: "Equilibrado · Español",
    sizeGb: 3.0,
    minRamGb: 12,
    estimatedSpeed: "~10–25 tokens/s en portátil",
    description: "Español muy natural y respuestas ágiles sin esperas largas de razonamiento (256K contexto).",
  },
  {
    id: "ollama-qwen35-2b",
    engine: "ollama",
    modelTag: "qwen3.5:2b",
    label: "Qwen 3.5 2B",
    badge: "Ligero · < 12 GB RAM",
    sizeGb: 2.7,
    minRamGb: 8,
    estimatedSpeed: "~15–30 tokens/s en portátil",
    description: "Muy ligero y veloz para portátiles de 8 GB RAM; buen español y bajo consumo.",
  },
  {
    id: "ollama-qwen35-4b",
    engine: "ollama",
    modelTag: "qwen3.5:4b",
    label: "Qwen 3.5 4B",
    badge: "Razonamiento",
    sizeGb: 3.4,
    minRamGb: 12,
    estimatedSpeed: "~6–14 tokens/s en portátil",
    description: "Razonamiento paso a paso más profundo en español (algo más lento en CPU pura).",
  },
  {
    id: "strata-inkling-sq10",
    engine: "strata",
    modelTag: "inkling-2-mini-sq-10",
    strataModel: "sq-10",
    label: "Strata · Inkling 2 Mini (SQ-10)",
    badge: "NVIDIA ≥ 6 GB + 24 GB RAM",
    sizeGb: 10.5,
    minRamGb: 24,
    estimatedSpeed: "~8–11 tokens/s (RTX 3050 6 GB)",
    description: "Pack estándar de Strata para NVIDIA ≥ 6 GB VRAM y ≥ 24 GB RAM. Excelente calidad en español.",
  },
  {
    id: "strata-inkling-sq15",
    engine: "strata",
    modelTag: "inkling-2-mini-sq-15",
    strataModel: "sq-15",
    label: "Strata · Inkling 2 Mini (SQ-15)",
    badge: "Alta calidad · ≥ 28 GB RAM",
    sizeGb: 14.4,
    minRamGb: 28,
    estimatedSpeed: "~8 tokens/s (RTX 3050 6 GB + 30 GB RAM)",
    description: "Pack ampliado de mayor precisión cuando dispones de ≥ 28 GB de RAM y NVIDIA ≥ 6 GB VRAM.",
  },
];

export function compareSemverLoose(a: string, b: string): number {
  const parse = (raw: string): [number, number, number] => {
    const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(raw);
    if (!match) return [0, 0, 0];
    return [Number(match[1] ?? 0), Number(match[2] ?? 0), Number(match[3] ?? 0)];
  };
  const [aMaj, aMin, aPat] = parse(a);
  const [bMaj, bMin, bPat] = parse(b);
  if (aMaj !== bMaj) return aMaj - bMaj;
  if (aMin !== bMin) return aMin - bMin;
  return aPat - bPat;
}

export function checkDiskSpaceForDownload(
  freeDiskGb: number,
  requiredGb: number,
): { readonly ok: boolean; readonly requiredWithMarginGb: number; readonly missingGb: number } {
  const requiredWithMarginGb = Math.round(requiredGb * DISK_SPACE_SAFETY_MARGIN * 10) / 10;
  const ok = freeDiskGb >= requiredWithMarginGb;
  const missingGb = ok ? 0 : Math.round((requiredWithMarginGb - freeDiskGb) * 10) / 10;
  return { ok, requiredWithMarginGb, missingGb };
}

export function buildHardwareRecommendation(hardware: HardwareProfile): LocalAiRecommendation {
  const isNvidiaPowerful = hardware.gpuVendor === "nvidia"
    && (hardware.vramGb ?? 0) >= 6
    && hardware.ramGb >= 24;

  if (isNvidiaPowerful) {
    const canOfferSq15 = hardware.ramGb >= 28;
    const options = LOCAL_AI_MODEL_CATALOG.filter((item) => item.id !== "strata-inkling-sq15" || canOfferSq15);
    return {
      recommendedEngine: "strata",
      recommendedModelId: "strata-inkling-sq10",
      reason: canOfferSq15
        ? `Tu equipo (${hardware.gpuName}, ${hardware.vramGb} GB VRAM y ${hardware.ramGb} GB RAM) puede mover Strata con Inkling 2 Mini SQ-10 (o SQ-15 con tus ${hardware.ramGb} GB de RAM). En una RTX 3050 da ~8 tokens/s.`
        : `Tu equipo (${hardware.gpuName}, ${hardware.vramGb} GB VRAM y ${hardware.ramGb} GB RAM) encaja con Strata e Inkling 2 Mini SQ-10 (~8–11 tokens/s en RTX 3050).`,
      options,
    };
  }

  if (hardware.ramGb < 12) {
    return {
      recommendedEngine: "ollama",
      recommendedModelId: "ollama-qwen35-2b",
      reason: `Con ${hardware.ramGb} GB de RAM recomendamos Ollama con Qwen 3.5 2B (~2,7 GB): ligero, rápido y con buen español.`,
      options: LOCAL_AI_MODEL_CATALOG.filter((item) => item.engine === "ollama" || item.id === "strata-inkling-sq10"),
    };
  }

  return {
    recommendedEngine: "ollama",
    recommendedModelId: "ollama-ministral-3-3b",
    reason: `Para tu portátil (${hardware.ramGb} GB RAM) recomendamos Ollama con Ministral 3 3B (~3,0 GB): español muy natural y respuestas fluidas.`,
    options: LOCAL_AI_MODEL_CATALOG.filter((item) => item.engine === "ollama" || item.id === "strata-inkling-sq10"),
  };
}
