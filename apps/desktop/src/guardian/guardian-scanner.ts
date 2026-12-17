import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";

import type {
  GuardianDuplicateGroup,
  GuardianFileEntry,
  GuardianSettings,
} from "./guardian-contract.js";
import {
  getForbiddenPathReason,
  hasProjectRootMarker,
  isProjectDirectoryName,
  matchesWholeWordKeywords,
  suggestDuplicateKeep,
  type PathSafetyContext,
} from "./guardian-safety.js";

const PARTIAL_HASH_WINDOW_BYTES = 64 * 1024;
const MAX_SCANNED_FILES = 50_000;
const MAX_UNUSED_RESULTS = 100;
const MAX_LARGE_RESULTS = 50;
const MAX_DUPLICATE_GROUPS = 80;
const MS_PER_MONTH = 30.4375 * 24 * 60 * 60 * 1000;

export type FileScanResult = {
  readonly scannedRoots: readonly string[];
  readonly skippedProtectedCount: number;
  readonly totalFilesScanned: number;
  readonly duplicates: readonly GuardianDuplicateGroup[];
  readonly unusedFiles: readonly GuardianFileEntry[];
  readonly largeFiles: readonly GuardianFileEntry[];
};

export type FileScanOptions = {
  readonly roots: readonly string[];
  readonly downloadsDir?: string;
  readonly settings: GuardianSettings;
  readonly safetyContext: PathSafetyContext;
  readonly now?: () => number;
  readonly signal?: AbortSignal;
};

/** Computes a streaming SHA-256 digest of a file without buffering the whole file in memory. */
export async function computeFileSha256(filePath: string, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new Error("Escaneo cancelado.");
  return new Promise<string>((resolveHash, rejectHash) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    const onAbort = () => {
      stream.destroy();
      rejectHash(new Error("Escaneo cancelado."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      rejectHash(error);
    });
    stream.on("end", () => {
      signal?.removeEventListener("abort", onAbort);
      resolveHash(hash.digest("hex"));
    });
  });
}

/** Fast pre-filter hash using the first and last 64 KB of a file. */
async function computePartialHash(filePath: string, sizeBytes: number): Promise<string> {
  if (sizeBytes <= PARTIAL_HASH_WINDOW_BYTES * 2) {
    return computeFileSha256(filePath);
  }
  const handle = await open(filePath, "r");
  try {
    const head = Buffer.allocUnsafe(PARTIAL_HASH_WINDOW_BYTES);
    const tail = Buffer.allocUnsafe(PARTIAL_HASH_WINDOW_BYTES);
    const headRead = await handle.read(head, 0, PARTIAL_HASH_WINDOW_BYTES, 0);
    const tailRead = await handle.read(
      tail,
      0,
      PARTIAL_HASH_WINDOW_BYTES,
      Math.max(0, sizeBytes - PARTIAL_HASH_WINDOW_BYTES),
    );
    const hash = createHash("sha256");
    hash.update(String(sizeBytes));
    hash.update(head.subarray(0, headRead.bytesRead));
    hash.update(tail.subarray(0, tailRead.bytesRead));
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

/**
 * Deterministic filesystem scan:
 * - Skips Windows system folders, protected folders, code/project folders, and whole-word excluded keywords.
 * - Uses max(mtimeMs, atimeMs) for unused detection so Windows' stale atime never misclassifies active files.
 * - Finds duplicates via size -> partial hash -> full SHA-256 and suggests (never auto-picks) which copy to keep.
 */
export async function scanUserFiles(options: FileScanOptions): Promise<FileScanResult> {
  const { roots, downloadsDir, settings, safetyContext, signal } = options;
  const nowMs = (options.now ?? Date.now)();
  const unusedCutoffMs = nowMs - settings.unusedMonths * MS_PER_MONTH;
  const largeMinBytes = settings.largeFileMinMb * 1024 * 1024;

  const scannedRoots: string[] = [];
  const files: GuardianFileEntry[] = [];
  let skippedProtectedCount = 0;

  const queue: Array<{ readonly dir: string; readonly root: string }> = [];
  for (const root of roots) {
    if (getForbiddenPathReason(root, safetyContext)) {
      skippedProtectedCount += 1;
      continue;
    }
    try {
      const info = await stat(root);
      if (info.isDirectory()) {
        scannedRoots.push(root);
        queue.push({ dir: root, root });
      }
    } catch {
      continue;
    }
  }

  while (queue.length > 0 && files.length < MAX_SCANNED_FILES) {
    if (signal?.aborted) throw new Error("Escaneo cancelado.");
    const { dir: currentDir, root: currentRoot } = queue.shift()!;
    let entries;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

    // Never scan inside code/project roots (e.g. folders containing .git, node_modules, package.json, etc.)
    const entryNames = entries.map((entry) => entry.name);
    if (currentDir !== currentRoot && hasProjectRootMarker(entryNames)) {
      skippedProtectedCount += 1;
      continue;
    }

    for (const entry of entries) {
      if (signal?.aborted) throw new Error("Escaneo cancelado.");
      if (files.length >= MAX_SCANNED_FILES) break;
      // Ignore symlinks / junctions to avoid loops and touching unexpected targets
      if (entry.isSymbolicLink()) continue;

      const fullPath = join(currentDir, entry.name);
      if (getForbiddenPathReason(fullPath, safetyContext)) {
        skippedProtectedCount += 1;
        continue;
      }

      const relPath = relative(currentRoot, fullPath);
      if (matchesWholeWordKeywords(relPath, settings.excludeKeywords)) {
        skippedProtectedCount += 1;
        continue;
      }

      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || isProjectDirectoryName(entry.name)) {
          skippedProtectedCount += 1;
          continue;
        }
        queue.push({ dir: fullPath, root: currentRoot });
        continue;
      }

      if (!entry.isFile()) continue;
      // Skip Windows hidden metadata files like desktop.ini / thumbs.db
      const lowerName = entry.name.toLowerCase();
      if (lowerName === "desktop.ini" || lowerName === "thumbs.db" || lowerName === ".ds_store") {
        continue;
      }

      try {
        const info = await stat(fullPath);
        if (!info.isFile()) continue;
        // Use the most recent of mtime and atime so stale Windows atime never flags active files as unused.
        const lastActivityMs = Math.max(info.mtimeMs, info.atimeMs);
        files.push({
          path: fullPath,
          name: entry.name,
          sizeBytes: info.size,
          mtimeMs: info.mtimeMs,
          atimeMs: info.atimeMs,
          lastActivityMs,
          extension: extname(entry.name).toLowerCase(),
        });
      } catch {
        continue;
      }
    }
  }

  // 1. Duplicates: group by exact size (> 0) -> partial hash -> full SHA-256
  const bySize = new Map<number, GuardianFileEntry[]>();
  for (const file of files) {
    if (file.sizeBytes <= 0) continue;
    const bucket = bySize.get(file.sizeBytes);
    if (bucket) bucket.push(file);
    else bySize.set(file.sizeBytes, [file]);
  }

  const duplicates: GuardianDuplicateGroup[] = [];
  let dupCounter = 0;
  for (const [sizeBytes, candidates] of bySize.entries()) {
    if (candidates.length < 2) continue;
    if (signal?.aborted) throw new Error("Escaneo cancelado.");

    const byPartial = new Map<string, GuardianFileEntry[]>();
    for (const candidate of candidates) {
      try {
        const partial = await computePartialHash(candidate.path, sizeBytes);
        const group = byPartial.get(partial);
        if (group) group.push(candidate);
        else byPartial.set(partial, [candidate]);
      } catch {
        continue;
      }
    }

    for (const partialGroup of byPartial.values()) {
      if (partialGroup.length < 2) continue;
      const bySha = new Map<string, GuardianFileEntry[]>();
      for (const candidate of partialGroup) {
        try {
          const sha256 = await computeFileSha256(candidate.path, signal);
          const exactGroup = bySha.get(sha256);
          if (exactGroup) exactGroup.push(candidate);
          else bySha.set(sha256, [candidate]);
        } catch {
          continue;
        }
      }

      for (const [sha256, exactFiles] of bySha.entries()) {
        if (exactFiles.length < 2) continue;
        const suggestion = suggestDuplicateKeep(exactFiles, downloadsDir);
        dupCounter += 1;
        duplicates.push({
          id: `dup-${dupCounter}-${sha256.slice(0, 8)}`,
          sha256,
          sizeBytes,
          recoverableBytes: sizeBytes * (exactFiles.length - 1),
          suggestedKeepPath: suggestion.keepPath,
          suggestedKeepReason: suggestion.reason,
          files: exactFiles,
        });
      }
    }
  }

  duplicates.sort((a, b) => b.recoverableBytes - a.recoverableBytes);

  // 2. Unused files (most recent of mtime/atime older than N months), largest first
  const unusedFiles = files
    .filter((file) => file.sizeBytes > 0 && file.lastActivityMs <= unusedCutoffMs)
    .sort((a, b) => b.sizeBytes - a.sizeBytes)
    .slice(0, MAX_UNUSED_RESULTS);

  // 3. Large files (>= threshold MB), largest first
  const largeFiles = files
    .filter((file) => file.sizeBytes >= largeMinBytes)
    .sort((a, b) => b.sizeBytes - a.sizeBytes)
    .slice(0, MAX_LARGE_RESULTS);

  return {
    scannedRoots,
    skippedProtectedCount,
    totalFilesScanned: files.length,
    duplicates: duplicates.slice(0, MAX_DUPLICATE_GROUPS),
    unusedFiles,
    largeFiles,
  };
}
