import { defaultProviderAuth, type ProviderProfile } from "./provider-contract.js";

export type ProviderHealthProbeOutcome = {
  readonly reachable: boolean;
  readonly state: "ready" | "unreachable" | "missing-secret";
  readonly code: string;
  readonly message: string;
  readonly latencyMs?: number;
};

const defaultProbeTimeoutMs = 2_500;

function buildAuthHeaders(profile: ProviderProfile, secret?: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (!secret || profile.adapter === "system-tts") return headers;
  const auth = profile.auth ?? defaultProviderAuth(profile.adapter);
  headers[auth.headerName] = auth.strategy === "bearer" ? `Bearer ${secret}` : secret;
  return headers;
}

/**
 * Probes an active HTTP provider profile to verify it is genuinely reachable
 * instead of assuming "ready" from static configuration alone.
 *
 * Strategy:
 *  1. Try `<origin>/health` (fast, zero-inference endpoint supported by Strata & local engines).
 *  2. Fall back to `<baseUrl>/models` (with stored credentials if present) for Ollama/LM Studio/OpenAI-compatible APIs.
 *  3. Distinguish unreachable servers (`unreachable`) from auth rejections (`missing-secret` on 401/403).
 */
export async function probeProviderEndpointHealth(
  profile: ProviderProfile,
  secret?: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  timeoutMs = defaultProbeTimeoutMs,
): Promise<ProviderHealthProbeOutcome> {
  if (profile.adapter === "system-tts" || !profile.baseUrl) {
    return {
      reachable: true,
      state: "ready",
      code: "provider.ready",
      message: "Proveedor local listo.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(profile.baseUrl.trim());
  } catch {
    return {
      reachable: false,
      state: "unreachable",
      code: "provider.unreachable",
      message: "La URL del proveedor no es válida.",
    };
  }

  const normalizedBase = profile.baseUrl.trim().replace(/\/+$/u, "");
  const headers = buildAuthHeaders(profile, secret);
  const modelsUrl = profile.adapter === "anthropic-text" && !normalizedBase.endsWith("/v1")
    ? `${normalizedBase}/v1/models`
    : `${normalizedBase}/models`;
  const healthUrl = `${parsed.origin}/health`;

  let sawAuthError: number | null = null;
  let lastHttpError: number | null = null;
  let lastNetworkError: string | null = null;

  const tryProbe = async (url: string, acceptHealthOnly: boolean): Promise<ProviderHealthProbeOutcome | null> => {
    const startedAt = Date.now();
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const latencyMs = Math.max(1, Date.now() - startedAt);
      if (response.ok) {
        return {
          reachable: true,
          state: "ready",
          code: "provider.ready",
          message: `Conectado (${latencyMs} ms).`,
          latencyMs,
        };
      }
      if (response.status === 401 || response.status === 403) {
        sawAuthError = response.status;
        return null;
      }
      if (!acceptHealthOnly || response.status >= 500) {
        lastHttpError = response.status;
      }
      return null;
    } catch (error) {
      lastNetworkError = error instanceof Error ? error.message : String(error);
      return null;
    }
  };

  // 1) Try /health first (Strata exposes GET /health with 200 OK).
  const healthResult = await tryProbe(healthUrl, true);
  if (healthResult) return healthResult;

  // 2) Fall back to /models (Ollama, LM Studio, OpenAI-compatible, Anthropic).
  const modelsResult = await tryProbe(modelsUrl, false);
  if (modelsResult) return modelsResult;

  if (sawAuthError !== null) {
    return {
      reachable: false,
      state: "missing-secret",
      code: "provider.auth.rejected",
      message: `El servidor respondió HTTP ${sawAuthError}: revisa o añade la clave de API.`,
    };
  }

  if (lastHttpError !== null) {
    return {
      reachable: false,
      state: "unreachable",
      code: "provider.unreachable",
      message: `El servidor en ${parsed.host} devolvió HTTP ${lastHttpError}.`,
    };
  }

  return {
    reachable: false,
    state: "unreachable",
    code: "provider.unreachable",
    message: lastNetworkError
      ? `Sin respuesta de ${parsed.host} (${lastNetworkError}).`
      : `El servidor no responde en ${parsed.host}.`,
  };
}
