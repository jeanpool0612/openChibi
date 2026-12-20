import { randomUUID } from "node:crypto";

export interface PluginErrorNotice {
  readonly id: string;
  readonly pluginId: string;
  readonly pluginName: string;
  readonly title: string;
  readonly message: string;
  readonly technicalDetail?: string;
  readonly createdAt: number;
}

export interface FormattedPluginError {
  readonly title: string;
  readonly message: string;
  readonly technicalDetail?: string;
}

type PluginErrorListener = (notice: PluginErrorNotice) => void;

const MAX_RECENT_PLUGIN_ERRORS = 12;
const DEDUPE_WINDOW_MS = 5_000;

const recentNotices: PluginErrorNotice[] = [];
const listeners = new Set<PluginErrorListener>();

function sanitizeTechnicalDetail(raw: string): string | undefined {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  // Strip Windows/POSIX absolute file paths so internal paths are never leaked to the UI.
  if (/(?:[A-Za-z]:\\|file:\/\/\/|\/Users\/|\/home\/)/i.test(cleaned)) {
    return undefined;
  }
  return cleaned.slice(0, 260);
}

/**
 * Translates common plugin/API errors into clear, actionable Spanish messages
 * while preserving a safe technical summary for the Control Center.
 */
export function formatPluginErrorInSpanish(
  pluginId: string,
  pluginName: string,
  rawError: unknown,
): FormattedPluginError {
  const raw = rawError instanceof Error ? rawError.message : String(rawError ?? "");
  const normalized = raw.trim();
  const displayName = pluginName.trim() || pluginId;
  const technicalDetail = sanitizeTechnicalDetail(normalized);
  const haystack = `${pluginId} ${displayName} ${normalized}`.toLowerCase();

  if (
    haystack.includes("spotify")
    && (/\b403\b/i.test(normalized) || /premium|forbidden|player command failed|restriction violated/i.test(normalized))
  ) {
    return {
      title: "Spotify ha rechazado la acción (HTTP 403)",
      message: "Spotify devolvió un error 403 al controlar la reproducción. Esta función requiere una cuenta de Spotify Premium y tener un dispositivo de reproducción activo (por ejemplo, la app de Spotify abierta).",
      ...(technicalDetail ? { technicalDetail } : {}),
    };
  }

  if (/\b401\b/i.test(normalized) || /unauthorized|invalid_token|token expired|not authenticated/i.test(normalized)) {
    return {
      title: "Sesión caducada o no autorizada (HTTP 401)",
      message: `${displayName} necesita volver a conectar su cuenta o revisar las credenciales configuradas en Plugins.`,
      ...(technicalDetail ? { technicalDetail } : {}),
    };
  }

  if (/\b403\b/i.test(normalized) || /\bforbidden\b/i.test(normalized)) {
    return {
      title: "Acceso denegado (HTTP 403)",
      message: `El servicio externo ha rechazado la petición de ${displayName} por falta de permisos (HTTP 403).`,
      ...(technicalDetail ? { technicalDetail } : {}),
    };
  }

  if (/\b429\b/i.test(normalized) || /rate limit|too many requests/i.test(normalized)) {
    return {
      title: "Límite de peticiones alcanzado (HTTP 429)",
      message: `${displayName} ha superado temporalmente el límite de peticiones del servicio. Espera unos segundos e inténtalo de nuevo.`,
      ...(technicalDetail ? { technicalDetail } : {}),
    };
  }

  if (/timed out|timeout|ETIMEDOUT|AbortError/i.test(normalized)) {
    return {
      title: "Tiempo de espera agotado",
      message: `${displayName} tardó demasiado en responder. Comprueba tu conexión o vuelve a intentarlo.`,
      ...(technicalDetail ? { technicalDetail } : {}),
    };
  }

  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|network|offline/i.test(normalized)) {
    return {
      title: "Sin conexión con el servicio",
      message: `${displayName} no pudo conectar con su servidor. Revisa tu conexión a Internet o el estado del servicio.`,
      ...(technicalDetail ? { technicalDetail } : {}),
    };
  }

  return {
    title: `Error en ${displayName}`,
    message: technicalDetail
      ? `${displayName} encontró un problema: ${technicalDetail}`
      : `${displayName} encontró un error inesperado. Revisa los registros en Configuración para más detalles.`,
    ...(technicalDetail ? { technicalDetail } : {}),
  };
}

export function recordPluginErrorNotice(options: {
  readonly pluginId: string;
  readonly pluginName?: string;
  readonly rawError: unknown;
  readonly now?: number;
}): PluginErrorNotice {
  const createdAt = options.now ?? Date.now();
  const pluginName = options.pluginName?.trim() || options.pluginId;
  const formatted = formatPluginErrorInSpanish(options.pluginId, pluginName, options.rawError);

  const latest = recentNotices[0];
  if (
    latest
    && latest.pluginId === options.pluginId
    && latest.title === formatted.title
    && latest.message === formatted.message
    && createdAt - latest.createdAt < DEDUPE_WINDOW_MS
  ) {
    return latest;
  }

  const notice: PluginErrorNotice = {
    id: randomUUID(),
    pluginId: options.pluginId,
    pluginName,
    title: formatted.title,
    message: formatted.message,
    ...(formatted.technicalDetail ? { technicalDetail: formatted.technicalDetail } : {}),
    createdAt,
  };

  recentNotices.unshift(notice);
  if (recentNotices.length > MAX_RECENT_PLUGIN_ERRORS) {
    recentNotices.length = MAX_RECENT_PLUGIN_ERRORS;
  }

  for (const listener of listeners) {
    try {
      listener(notice);
    } catch (error) {
      void error;
    }
  }

  return notice;
}

export function listPluginErrorNotices(): readonly PluginErrorNotice[] {
  return [...recentNotices];
}

export function dismissPluginErrorNotice(id: string): readonly PluginErrorNotice[] {
  const index = recentNotices.findIndex((entry) => entry.id === id);
  if (index !== -1) recentNotices.splice(index, 1);
  return listPluginErrorNotices();
}

export function clearPluginErrorNotices(): void {
  recentNotices.length = 0;
}

export function subscribePluginErrorNotices(listener: PluginErrorListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
