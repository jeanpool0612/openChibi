function normalizeTrustedUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "file:") {
      // Windows drive letters can differ in casing between pathToFileURL and webContents.getURL().
      return decodeURIComponent(parsed.href).replace(/^file:\/\/\/([A-Za-z]):/, (_m, drive: string) => `file:///${drive.toLowerCase()}:`);
    }
    return parsed.href;
  } catch (error) {
    void error;
    return trimmed;
  }
}

function matchesTrustedUrl(url: string, allowedUrls: readonly string[]): boolean {
  if (!url) return false;
  if (allowedUrls.includes(url)) return true;
  const normalized = normalizeTrustedUrl(url);
  return allowedUrls.some((allowed) => normalizeTrustedUrl(allowed) === normalized);
}

export function isVoiceMediaPermissionAllowed(
  permission: string,
  url: string,
  details: unknown,
  captureDocumentUrls: readonly string[],
  speakerDocumentUrls: readonly string[],
): boolean {
  if (permission === "speaker-selection") return matchesTrustedUrl(url, speakerDocumentUrls);
  return permission === "media" && matchesTrustedUrl(url, captureDocumentUrls) && isAudioOnlyMediaRequest(details);
}

function isAudioOnlyMediaRequest(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const record = value as { readonly mediaTypes?: unknown; readonly mediaType?: unknown };
  // setPermissionRequestHandler provides mediaTypes: string[]
  if (Array.isArray(record.mediaTypes)) {
    return record.mediaTypes.length === 1 && record.mediaTypes[0] === "audio";
  }
  // setPermissionCheckHandler provides mediaType: "audio" | "video" | "unknown" (or omits it for device enumeration)
  if (typeof record.mediaType === "string") {
    return record.mediaType === "audio" || record.mediaType === "unknown";
  }
  return "requestingUrl" in record || "securityOrigin" in record;
}
