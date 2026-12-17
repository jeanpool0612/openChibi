import type {
  ControlCenterIpcSenderEvent,
  TypedControlCenterRegisterHandle,
} from "../ipc/control-center-ipc-contract.js";
import type { LocalAiSetupService } from "../local-ai-setup/local-ai-setup-service.js";

export function installControlCenterLocalAiSetupIpcHandlers<TEvent extends ControlCenterIpcSenderEvent>(options: {
  readonly registerHandle: TypedControlCenterRegisterHandle<TEvent>;
  readonly getService: () => LocalAiSetupService;
}): void {
  options.registerHandle("openpets:local-ai-setup-probe", async () => options.getService().probeEnvironment());
  options.registerHandle("openpets:local-ai-setup-test-server", async (_event, baseUrl, apiKey) =>
    options.getService().testRemoteServer(baseUrl, apiKey),
  );
  options.registerHandle("openpets:local-ai-setup-connect", async (_event, input) =>
    options.getService().connectProvider(input),
  );
  options.registerHandle("openpets:local-ai-setup-install", async (_event, input) =>
    options.getService().startInstallAndConfigure(input),
  );
  options.registerHandle("openpets:local-ai-setup-pause", async () => {
    options.getService().pauseInstall();
    return { paused: true as const };
  });
  options.registerHandle("openpets:local-ai-setup-cancel", async () => {
    options.getService().cancelInstall();
    return { cancelled: true as const };
  });
  options.registerHandle("openpets:local-ai-setup-dismiss", async (_event, failedReason) => {
    options.getService().dismissSetup(failedReason);
    return { ok: true as const };
  });
}
