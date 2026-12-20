import { app } from "electron";

import { LocalWhisperService } from "./local-whisper-service.js";
import type { LocalWhisperProgress } from "./local-whisper-contract.js";
import { info } from "../shared/logger.js";

let serviceInstance: LocalWhisperService | null = null;
const progressListeners = new Set<(progress: LocalWhisperProgress) => void>();
let configuredCallback: (() => void) | null = null;

export function getLocalWhisperService(): LocalWhisperService {
  if (!serviceInstance) {
    serviceInstance = new LocalWhisperService({
      dataDir: app.getPath("userData"),
      onProgress: (progress) => {
        for (const listener of progressListeners) {
          try {
            listener(progress);
          } catch (error) {
            void error;
          }
        }
      },
      onConfigured: () => {
        configuredCallback?.();
      },
    });
  }
  return serviceInstance;
}

export function setLocalWhisperConfiguredCallback(cb: (() => void) | null): void {
  configuredCallback = cb;
}

export function subscribeLocalWhisperProgress(listener: (progress: LocalWhisperProgress) => void): () => void {
  progressListeners.add(listener);
  return () => {
    progressListeners.delete(listener);
  };
}

export async function shutdownLocalWhisperService(): Promise<void> {
  if (!serviceInstance) return;
  serviceInstance.cancelInstall();
  await serviceInstance.stopServer();
  info("voice", "local whisper runtime stopped");
}
