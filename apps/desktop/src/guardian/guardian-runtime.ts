import type {
  AssistantJsonObject,
  PetAssistantCapability,
  PetAssistantCapabilityExecutionOutcome,
} from "../assistant/pet-assistant-types.js";
import {
  PcGuardianService,
  type PcGuardianServiceDependencies,
} from "./guardian-service.js";

let guardianService: PcGuardianService | null = null;

export function initializePcGuardianService(deps: PcGuardianServiceDependencies): PcGuardianService {
  if (guardianService) return guardianService;
  guardianService = new PcGuardianService(deps);
  guardianService.startScheduler();
  return guardianService;
}

export function getPcGuardianService(): PcGuardianService | null {
  return guardianService;
}

export function stopPcGuardianService(): void {
  guardianService?.stop();
  guardianService = null;
}

export type BuiltInHostCapability = {
  readonly pluginId: string;
  readonly capability: PetAssistantCapability["capability"];
  readonly execute: (
    input: AssistantJsonObject,
    signal: AbortSignal,
  ) => Promise<PetAssistantCapabilityExecutionOutcome>;
};

/**
 * Exposes read-only PC Guardian capabilities to Chibi's native Assistant so the
 * user can ask in chat for a scan or status summary. Destructive/mutating
 * actions are NEVER exposed to the LLM and always stay in the explicit UI flow.
 */
export function createGuardianHostCapabilities(): readonly BuiltInHostCapability[] {
  return [
    {
      pluginId: "openpets.guardian",
      capability: {
        id: "status",
        label: "Consultar estado del Guardián del PC",
        description:
          "Devuelve el resumen del último escaneo del Guardián del PC (duplicados, archivos sin usar, archivos grandes, programas de inicio, procesos a revisar y cuarentena). Solo lectura.",
        inputSchema: { type: "object", properties: {} },
      },
      execute: async () => {
        const service = guardianService;
        if (!service) {
          return {
            ok: false,
            error: {
              stage: "handler",
              code: "guardian_unavailable",
              message: "El servicio del Guardián del PC no está disponible.",
            },
          };
        }
        return {
          ok: true,
          result: service.getCompactSummaryForAssistant() as AssistantJsonObject,
        };
      },
    },
    {
      pluginId: "openpets.guardian",
      capability: {
        id: "scan",
        label: "Ejecutar escaneo del Guardián del PC",
        description:
          "Lanza un escaneo determinista de las carpetas configuradas (duplicados, sin usar, grandes, inicio y procesos) y devuelve el resumen compacto. Nunca borra ni mueve archivos automáticamente.",
        inputSchema: { type: "object", properties: {} },
      },
      execute: async () => {
        const service = guardianService;
        if (!service) {
          return {
            ok: false,
            error: {
              stage: "handler",
              code: "guardian_unavailable",
              message: "El servicio del Guardián del PC no está disponible.",
            },
          };
        }
        try {
          await service.runScan("manual");
          return {
            ok: true,
            result: service.getCompactSummaryForAssistant() as AssistantJsonObject,
          };
        } catch (error) {
          return {
            ok: false,
            error: {
              stage: "handler",
              code: "scan_failed",
              message: error instanceof Error ? error.message : "No se pudo completar el escaneo.",
            },
          };
        }
      },
    },
  ];
}
