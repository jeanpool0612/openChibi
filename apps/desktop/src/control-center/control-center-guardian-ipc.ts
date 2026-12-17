import type {
  GuardianExplainRequest,
  GuardianSettingsPatch,
} from "../guardian/guardian-contract.js";
import type { PcGuardianService } from "../guardian/guardian-service.js";
import type { TypedControlCenterRegisterHandle } from "../ipc/control-center-ipc-contract.js";

export type ControlCenterGuardianIpcDependencies = {
  readonly registerHandle: TypedControlCenterRegisterHandle;
  readonly getService: () => PcGuardianService | null;
  readonly pickFolder: () => Promise<string | null>;
  readonly revealPath: (filePath: string) => void;
};

function requireService(getService: () => PcGuardianService | null): PcGuardianService {
  const service = getService();
  if (!service) throw new Error("El servicio del Guardián del PC todavía no está listo.");
  return service;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function installControlCenterGuardianIpcHandlers(
  deps: ControlCenterGuardianIpcDependencies,
): void {
  const { registerHandle, getService, pickFolder, revealPath } = deps;

  registerHandle("openpets:guardian-snapshot", async () => {
    return requireService(getService).getSnapshot();
  });

  registerHandle("openpets:guardian-update-settings", async (_event, patch: unknown) => {
    if (!isRecord(patch)) throw new Error("Configuración del Guardián no válida.");
    return requireService(getService).updateSettings(patch as GuardianSettingsPatch);
  });

  registerHandle("openpets:guardian-scan", async () => {
    const service = requireService(getService);
    const report = await service.runScan("manual");
    const snapshot = await service.getSnapshot();
    return { report, snapshot };
  });

  registerHandle("openpets:guardian-cancel-scan", async () => {
    return { cancelled: requireService(getService).cancelScan() };
  });

  registerHandle("openpets:guardian-cancel-quarantine", async () => {
    return { cancelled: requireService(getService).cancelQuarantine() };
  });

  registerHandle("openpets:guardian-quarantine-files", async (_event, filePaths: unknown, reason: unknown) => {
    if (!Array.isArray(filePaths) || filePaths.some((p) => typeof p !== "string" || p.trim() === "")) {
      throw new Error("Lista de archivos para cuarentena no válida.");
    }
    const safeReason = typeof reason === "string" && reason.trim() ? reason.trim() : "Seleccionado por el usuario";
    return requireService(getService).quarantineFiles(filePaths as string[], safeReason, "manual");
  });

  registerHandle("openpets:guardian-trash-files", async (_event, filePaths: unknown, reason: unknown) => {
    if (!Array.isArray(filePaths) || filePaths.some((p) => typeof p !== "string" || p.trim() === "")) {
      throw new Error("Lista de archivos para Papelera no válida.");
    }
    const safeReason = typeof reason === "string" && reason.trim() ? reason.trim() : "Duplicado enviado a Papelera";
    return requireService(getService).trashFilesDirectly(filePaths as string[], safeReason);
  });

  registerHandle("openpets:guardian-test-smb", async (_event, smbPath: unknown) => {
    if (typeof smbPath !== "string") throw new Error("Ruta SMB no válida.");
    return requireService(getService).testSmbConnection(smbPath);
  });

  registerHandle("openpets:guardian-restore-item", async (_event, id: unknown) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("ID de cuarentena no válido.");
    return requireService(getService).restoreQuarantineItem(id);
  });

  registerHandle("openpets:guardian-trash-item", async (_event, id: unknown) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("ID de cuarentena no válido.");
    return requireService(getService).trashQuarantineItem(id, "manual");
  });

  registerHandle("openpets:guardian-trash-expired", async () => {
    return requireService(getService).trashExpiredQuarantine("manual");
  });

  registerHandle("openpets:guardian-delete-item", async (_event, id: unknown, confirmed: unknown) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("ID de cuarentena no válido.");
    if (confirmed !== true) throw new Error("El borrado definitivo requiere confirmación explícita adicional.");
    return requireService(getService).permanentlyDeleteQuarantineItem(id, true);
  });

  registerHandle("openpets:guardian-disable-startup", async (_event, entryId: unknown) => {
    if (typeof entryId !== "string" || !entryId.trim()) throw new Error("ID de elemento de inicio no válido.");
    return requireService(getService).disableStartupItem(entryId);
  });

  registerHandle("openpets:guardian-restore-startup", async (_event, backupId: unknown) => {
    if (typeof backupId !== "string" || !backupId.trim()) throw new Error("ID de copia de inicio no válido.");
    return requireService(getService).restoreStartupItem(backupId);
  });

  registerHandle("openpets:guardian-explain", async (_event, request: unknown) => {
    if (!isRecord(request) || typeof request.name !== "string" || typeof request.kind !== "string") {
      throw new Error("Solicitud de explicación no válida.");
    }
    return requireService(getService).explainFinding(request as unknown as GuardianExplainRequest);
  });

  registerHandle("openpets:guardian-pick-folder", async () => {
    return { path: await pickFolder() };
  });

  registerHandle("openpets:guardian-reveal-path", async (_event, filePath: unknown) => {
    if (typeof filePath !== "string" || !filePath.trim()) throw new Error("Ruta no válida.");
    revealPath(filePath);
    return { ok: true };
  });
}
