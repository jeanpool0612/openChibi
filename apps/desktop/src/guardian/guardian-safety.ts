import { basename, dirname, normalize, resolve } from "node:path";
import type { GuardianFileEntry } from "./guardian-contract.js";

/** Markers inside a directory that prove it is a code/software project root. */
export const PROJECT_ROOT_MARKERS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "package.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "package-lock.json",
  "pyproject.toml",
  "requirements.txt",
  "cargo.toml",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "composer.json",
  "gemfile",
  "cmakelists.txt",
  ".venv",
  "venv",
  ".hg",
  ".svn",
]);

/** Directory names that indicate developer/code workspaces or tooling. */
const PROJECT_DIR_EXACT_NAMES: ReadonlySet<string> = new Set([
  "dev",
  "code",
  "openchibi",
  "openpets",
  "node_modules",
  ".git",
  ".vscode",
  ".idea",
  "repos",
  "repositories",
  "projects",
  "proyectos",
  "workspace",
  "workspaces",
  "__pycache__",
  "target",
  "dist",
  "build",
]);

/** Forbidden Windows system folder prefixes (normalized lowercase forward-slash). */
const FORBIDDEN_WINDOWS_ROOT_PREFIXES: readonly string[] = [
  "c:/windows",
  "c:/program files",
  "c:/program files (x86)",
  "c:/programdata",
  "c:/$recycle.bin",
  "c:/system volume information",
  "c:/recovery",
  "c:/boot",
  "c:/msocache",
  "c:/perflogs",
];

/** Forbidden POSIX (Linux / macOS) system folder prefixes. */
const FORBIDDEN_POSIX_ROOT_PREFIXES: readonly string[] = [
  "/bin",
  "/boot",
  "/dev",
  "/etc",
  "/lib",
  "/lib64",
  "/proc",
  "/root",
  "/run",
  "/sbin",
  "/snap",
  "/sys",
  "/usr",
  "/var",
  "/system",
  "/library",
  "/applications",
];

/** Normalizes a filesystem path into a comparable lowercase forward-slash form. */
export function normalizeComparablePath(inputPath: string): string {
  const resolved = resolve(normalize(inputPath));
  return resolved.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** Strips accents and splits a segment into whole Unicode word tokens. */
export function tokenizeWholeWords(text: string): readonly string[] {
  const normalized = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const matches = normalized.match(/[\p{L}\p{N}]+/gu);
  return matches ?? [];
}

/**
 * Checks whether any segment of a file or folder path contains one of the
 * configured keywords as a WHOLE word (never as a substring).
 *
 * Example: keyword "uni" matches "Uni", "mi-uni", "uni_2026" — but does NOT
 * match "Unity", "community", or "reunion".
 */
export function matchesWholeWordKeywords(
  filePath: string,
  keywords: readonly string[],
): string | null {
  if (keywords.length === 0) return null;
  const keywordSet = new Set<string>();
  for (const raw of keywords) {
    const tokens = tokenizeWholeWords(raw);
    if (tokens.length === 1 && tokens[0]) {
      keywordSet.add(tokens[0]);
    } else if (tokens.length > 1) {
      keywordSet.add(tokens.join(" "));
    }
  }
  if (keywordSet.size === 0) return null;

  const segments = filePath.replace(/\\/g, "/").split("/").filter(Boolean);
  for (const segment of segments) {
    const tokens = tokenizeWholeWords(segment);
    for (const token of tokens) {
      if (keywordSet.has(token)) return token;
    }
    if (tokens.length > 1) {
      const joined = tokens.join(" ");
      for (const keyword of keywordSet) {
        if (keyword.includes(" ") && joined.includes(keyword)) {
          return keyword;
        }
      }
    }
  }
  return null;
}

/** Checks whether a directory name itself looks like a dev/project folder (e.g. projects, workspace). */
export function isProjectDirectoryName(dirName: string): boolean {
  const lower = dirName.trim().toLowerCase();
  if (!lower) return false;
  if (PROJECT_DIR_EXACT_NAMES.has(lower)) return true;
  if (/^dev[-_]/i.test(lower)) return true;
  return false;
}

/** Checks whether the entries inside a directory mark it as a software project root. */
export function hasProjectRootMarker(entryNames: readonly string[]): boolean {
  for (const name of entryNames) {
    const lower = name.toLowerCase();
    if (PROJECT_ROOT_MARKERS.has(lower)) return true;
    if (lower.endsWith(".sln") || lower.endsWith(".csproj") || lower.endsWith(".fsproj") || lower.endsWith(".vcxproj")) {
      return true;
    }
  }
  return false;
}

export type PathSafetyContext = {
  readonly protectedPaths?: readonly string[];
  readonly quarantineDirs?: readonly string[];
  readonly appDataPaths?: readonly string[];
};

function isInsidePath(targetNormalized: string, rootNormalized: string): boolean {
  if (!rootNormalized) return false;
  return targetNormalized === rootNormalized || targetNormalized.startsWith(`${rootNormalized}/`);
}

/**
 * Returns a non-null reason if a path is strictly forbidden from scanning,
 * quarantining, or deleting (Windows system folders, AppData, quarantine dirs,
 * or user-protected folders).
 */
export function getForbiddenPathReason(
  filePath: string,
  context: PathSafetyContext = {},
): string | null {
  if (!filePath || filePath.trim() === "") return "Ruta vacía.";
  const normalized = normalizeComparablePath(filePath);

  // Never allow drive roots themselves (e.g. C:\ or D:\ or /)
  const rawForward = filePath.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (/^[a-z]:$/.test(normalized) || /^[a-z]:$/.test(rawForward) || normalized === "/" || rawForward === "") {
    return "No se permite operar sobre la raíz del disco.";
  }

  // System drive root folders on any Windows drive letter (works on both Windows and POSIX hosts)
  const withoutDrive = normalized.replace(/^[a-z]:/, "c:");
  const rawWithoutDrive = rawForward.replace(/^[a-z]:/, "c:");
  for (const prefix of FORBIDDEN_WINDOWS_ROOT_PREFIXES) {
    if (isInsidePath(withoutDrive, prefix) || isInsidePath(rawWithoutDrive, prefix)) {
      return "Carpeta protegida del sistema Windows.";
    }
  }

  // System folders on Linux and macOS (check raw path too when running tests cross-platform)
  for (const prefix of FORBIDDEN_POSIX_ROOT_PREFIXES) {
    if (isInsidePath(normalized, prefix) || isInsidePath(rawForward, prefix)) {
      return "Carpeta protegida del sistema.";
    }
  }

  // Block hidden AppData and POSIX sensitive dot-config locations for file cleanup
  const segments = normalized.split("/");
  if (
    segments.includes("appdata")
    || segments.includes("$recycle.bin")
    || segments.includes("system volume information")
    || segments.includes(".config")
    || segments.includes(".local")
    || segments.includes(".cache")
    || segments.includes(".ssh")
    || segments.includes(".gnupg")
  ) {
    return "Carpeta de datos de aplicación o del sistema protegida.";
  }

  for (const appData of context.appDataPaths ?? []) {
    if (appData && isInsidePath(normalized, normalizeComparablePath(appData))) {
      return "Carpeta de datos de aplicación protegida.";
    }
  }

  for (const quarantineDir of context.quarantineDirs ?? []) {
    if (quarantineDir && isInsidePath(normalized, normalizeComparablePath(quarantineDir))) {
      return "Carpeta de cuarentena del Guardián del PC.";
    }
  }

  for (const protectedPath of context.protectedPaths ?? []) {
    if (protectedPath && isInsidePath(normalized, normalizeComparablePath(protectedPath))) {
      return "Carpeta protegida por el usuario.";
    }
  }

  return null;
}

/** Validates an optional SMB UNC path like \\192.168.1.50\cuarentena. */
export function validateOptionalSmbPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  if (!/^\\\\[^\\/:*?"<>|\s]+\\[^\\/:*?"<>|]+(?:\\[^:*?"<>|]*)*$/.test(trimmed)) {
    throw new Error("La ruta SMB debe tener formato \\\\servidor\\recurso (por ejemplo \\\\192.168.1.50\\cuarentena).");
  }
  return trimmed.replace(/\\+$/, "");
}

const COPY_SUFFIX_PATTERN = /(?:\s*\(\d+\)|\s*-\s*(?:copia|copy)(?:\s*\(\d+\))?|\s+copy(?:\s+\d+)?)$/i;

function hasCopySuffix(fileName: string): boolean {
  const dot = fileName.lastIndexOf(".");
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  return COPY_SUFFIX_PATTERN.test(stem);
}

/**
 * Suggests which copy in a duplicate group should be kept (the user ALWAYS
 * confirms; duplicates are never auto-deleted or auto-quarantined).
 *
 * Preference order:
 * 1. Copy outside Downloads (organized folder beats temporary Downloads).
 * 2. Copy without "(1)" / "- copia" / "- Copy" suffix in its filename.
 * 3. Shorter folder depth.
 * 4. Most recent activity timestamp.
 */
export function suggestDuplicateKeep(
  files: readonly GuardianFileEntry[],
  downloadsDir?: string,
): { readonly keepPath: string; readonly reason: string } {
  if (files.length === 0) {
    return { keepPath: "", reason: "" };
  }
  const normalizedDownloads = downloadsDir ? normalizeComparablePath(downloadsDir) : "";
  const isInDownloads = (filePath: string): boolean =>
    Boolean(normalizedDownloads) && isInsidePath(normalizeComparablePath(filePath), normalizedDownloads);

  const scored = files.map((file) => {
    const inDownloads = isInDownloads(file.path);
    const copyName = hasCopySuffix(file.name);
    const depth = normalizeComparablePath(dirname(file.path)).split("/").filter(Boolean).length;
    return { file, inDownloads, copyName, depth };
  });

  scored.sort((a, b) => {
    if (a.inDownloads !== b.inDownloads) return a.inDownloads ? 1 : -1;
    if (a.copyName !== b.copyName) return a.copyName ? 1 : -1;
    if (a.depth !== b.depth) return a.depth - b.depth;
    if (a.file.lastActivityMs !== b.file.lastActivityMs) return b.file.lastActivityMs - a.file.lastActivityMs;
    return a.file.path.localeCompare(b.file.path);
  });

  const best = scored[0]!;
  const anyInDownloads = scored.some((item) => item.inDownloads);
  const reason = !best.inDownloads && anyInDownloads
    ? "No está en Descargas"
    : !best.copyName && scored.some((item) => item.copyName)
      ? "Nombre original (sin sufijo de copia)"
      : `Ruta más limpia (${basename(dirname(best.file.path))})`;

  return { keepPath: best.file.path, reason };
}
