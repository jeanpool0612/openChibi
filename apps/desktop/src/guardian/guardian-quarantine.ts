import { constants, createReadStream, createWriteStream } from "node:fs";
import { access, copyFile, mkdir, stat, statfs, unlink } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { pipeline } from "node:stream/promises";

import type {
  GuardianQuarantineItem,
  GuardianQuarantineStorageKind,
} from "./guardian-contract.js";
import { computeFileSha256 } from "./guardian-scanner.js";
import {
  getForbiddenPathReason,
  type PathSafetyContext,
} from "./guardian-safety.js";

const FREE_SPACE_SAFETY_MARGIN_BYTES = 10 * 1024 * 1024;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export type ResolvedQuarantineTarget = {
  readonly dir: string;
  readonly kind: GuardianQuarantineStorageKind;
  readonly fallbackNotice?: string;
};

/**
 * Resolves the active quarantine directory: tries the configured SMB share first
 * (when set) and transparently falls back to local quarantine if unavailable.
 */
export async function resolveQuarantineTarget(
  localQuarantineDir: string,
  smbQuarantinePath: string,
): Promise<ResolvedQuarantineTarget> {
  const trimmedSmb = smbQuarantinePath.trim();
  if (trimmedSmb) {
    try {
      await mkdir(trimmedSmb, { recursive: true });
      await access(trimmedSmb, constants.W_OK);
      return { dir: trimmedSmb, kind: "smb" };
    } catch {
      await mkdir(localQuarantineDir, { recursive: true });
      return {
        dir: localQuarantineDir,
        kind: "local",
        fallbackNotice: `No se pudo acceder a la carpeta compartida (${trimmedSmb}); se usa cuarentena local.`,
      };
    }
  }
  await mkdir(localQuarantineDir, { recursive: true });
  return { dir: localQuarantineDir, kind: "local" };
}

function sanitizeFileNameForQuarantine(fileName: string): string {
  const cleaned = fileName.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return cleaned.slice(0, 120) || "archivo";
}

async function assertSufficientDiskSpace(destDir: string, requiredBytes: number): Promise<void> {
  try {
    const fsInfo = await statfs(destDir);
    const available = Number(fsInfo.bavail) * Number(fsInfo.bsize);
    if (Number.isFinite(available) && available < requiredBytes + FREE_SPACE_SAFETY_MARGIN_BYTES) {
      throw new Error(
        `Espacio libre insuficiente en el destino de cuarentena (se necesitan ${Math.ceil((requiredBytes + FREE_SPACE_SAFETY_MARGIN_BYTES) / (1024 * 1024))} MB).`,
      );
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("Espacio libre insuficiente")) {
      throw error;
    }
    // Some SMB shares on Windows do not support statfs cleanly; proceed safely with hash verification.
  }
}

export type QuarantineMoveOptions = {
  readonly filePath: string;
  readonly reason: string;
  readonly localQuarantineDir: string;
  readonly smbQuarantinePath: string;
  readonly retentionDays: number;
  readonly safetyContext: PathSafetyContext;
  readonly now?: () => number;
  readonly signal?: AbortSignal;
};

async function copyFileCancellable(
  sourcePath: string,
  destinationPath: string,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw new Error("Operación cancelada por el usuario.");
  const readStream = createReadStream(sourcePath);
  const writeStream = createWriteStream(destinationPath, { flags: "wx" });
  try {
    await pipeline(readStream, writeStream, ...(signal ? [{ signal }] : []));
  } catch (error) {
    await unlink(destinationPath).catch(() => undefined);
    if (signal?.aborted) {
      throw new Error("Operación cancelada por el usuario.");
    }
    throw error;
  }
}

/**
 * Safely moves a file to quarantine:
 * 1. Re-validates system/protected path prohibitions.
 * 2. Checks free disk space on destination.
 * 3. Computes SHA-256 of source.
 * 4. Streams copy to quarantine (cancellable via AbortSignal).
 * 5. Verifies destination SHA-256 matches source exactly before removing original.
 */
export async function moveFileToQuarantine(
  options: QuarantineMoveOptions,
): Promise<{ readonly item: GuardianQuarantineItem; readonly fallbackNotice?: string }> {
  const {
    filePath,
    reason,
    localQuarantineDir,
    smbQuarantinePath,
    retentionDays,
    safetyContext,
    signal,
  } = options;
  const nowMs = (options.now ?? Date.now)();

  if (signal?.aborted) {
    throw new Error("Operación cancelada por el usuario.");
  }

  const forbiddenReason = getForbiddenPathReason(filePath, safetyContext);
  if (forbiddenReason) {
    throw new Error(`Operación bloqueada por seguridad: ${forbiddenReason}`);
  }

  const fileStat = await stat(filePath);
  if (!fileStat.isFile()) {
    throw new Error("Solo se pueden mover archivos individuales a cuarentena.");
  }

  const target = await resolveQuarantineTarget(localQuarantineDir, smbQuarantinePath);
  if (signal?.aborted) {
    throw new Error("Operación cancelada por el usuario.");
  }
  await assertSufficientDiskSpace(target.dir, fileStat.size);

  const sourceSha256 = await computeFileSha256(filePath, signal);
  const id = `q-${nowMs}-${Math.random().toString(36).slice(2, 8)}`;
  const fileName = basename(filePath);
  const quarantinePath = join(target.dir, `${id}__${sanitizeFileNameForQuarantine(fileName)}`);

  await copyFileCancellable(filePath, quarantinePath, signal);
  let copySha256: string;
  try {
    copySha256 = await computeFileSha256(quarantinePath, signal);
  } catch (error) {
    await unlink(quarantinePath).catch(() => undefined);
    if (signal?.aborted) {
      throw new Error("Operación cancelada por el usuario.");
    }
    throw error;
  }

  if (copySha256 !== sourceSha256) {
    await unlink(quarantinePath).catch(() => undefined);
    throw new Error("La verificación de integridad SHA-256 falló tras copiar a cuarentena. El archivo original no se ha tocado.");
  }

  if (signal?.aborted) {
    await unlink(quarantinePath).catch(() => undefined);
    throw new Error("Operación cancelada por el usuario.");
  }

  try {
    await unlink(filePath);
  } catch (error) {
    await unlink(quarantinePath).catch(() => undefined);
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
    if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
      throw new Error("No se pudo retirar el archivo original porque está abierto en otro programa o protegido contra escritura. El archivo sigue en su sitio.");
    }
    throw error;
  }

  const item: GuardianQuarantineItem = {
    id,
    originalPath: filePath,
    fileName,
    quarantinePath,
    storageKind: target.kind,
    sha256: sourceSha256,
    sizeBytes: fileStat.size,
    quarantinedAt: nowMs,
    expiresAt: nowMs + retentionDays * MS_PER_DAY,
    reason,
    status: "quarantined",
  };

  return { item, ...(target.fallbackNotice ? { fallbackNotice: target.fallbackNotice } : {}) };
}

async function resolveNonConflictingRestorePath(originalPath: string): Promise<string> {
  try {
    await access(originalPath, constants.F_OK);
  } catch {
    return originalPath;
  }
  const dir = dirname(originalPath);
  const ext = extname(originalPath);
  const stem = basename(originalPath, ext);
  for (let i = 1; i <= 99; i += 1) {
    const suffix = i === 1 ? " (restaurado)" : ` (restaurado ${i})`;
    const candidate = join(dir, `${stem}${suffix}${ext}`);
    try {
      await access(candidate, constants.F_OK);
    } catch {
      return candidate;
    }
  }
  throw new Error("Ya existe un archivo en la ruta original y no se pudo encontrar un nombre libre para restaurar.");
}

/**
 * Restores a quarantined file back to its original path (verifying SHA-256 integrity
 * before removing the quarantine copy, and never overwriting an existing newer file).
 */
export async function restoreQuarantinedFile(
  item: GuardianQuarantineItem,
): Promise<{ readonly restoredPath: string }> {
  if (item.status !== "quarantined") {
    throw new Error("Este elemento ya no está en cuarentena.");
  }
  await stat(item.quarantinePath);
  const currentSha = await computeFileSha256(item.quarantinePath);
  if (currentSha !== item.sha256) {
    throw new Error("El archivo en cuarentena no coincide con su huella SHA-256 original.");
  }

  await mkdir(dirname(item.originalPath), { recursive: true });
  const destination = await resolveNonConflictingRestorePath(item.originalPath);
  await copyFile(item.quarantinePath, destination, constants.COPYFILE_EXCL);
  const restoredSha = await computeFileSha256(destination);
  if (restoredSha !== item.sha256) {
    await unlink(destination).catch(() => undefined);
    throw new Error("La verificación SHA-256 falló al restaurar el archivo.");
  }
  await unlink(item.quarantinePath);
  return { restoredPath: destination };
}

/** Sends a quarantined file to the OS Recycle Bin (never bypassing the trash). */
export async function trashQuarantinedFile(
  item: GuardianQuarantineItem,
  trashItemFn: (path: string) => Promise<void>,
): Promise<void> {
  if (item.status !== "quarantined") {
    throw new Error("Este elemento ya no está en cuarentena.");
  }
  await stat(item.quarantinePath);
  await trashItemFn(item.quarantinePath);
}

/** Permanently deletes a quarantined copy (requires explicit double confirmation from caller). */
export async function permanentlyDeleteQuarantinedFile(
  item: GuardianQuarantineItem,
  confirmedPermanentDelete: boolean,
): Promise<void> {
  if (!confirmedPermanentDelete) {
    throw new Error("El borrado definitivo requiere confirmación explícita adicional.");
  }
  if (item.status !== "quarantined") {
    throw new Error("Este elemento ya no está en cuarentena.");
  }
  await unlink(item.quarantinePath);
}
