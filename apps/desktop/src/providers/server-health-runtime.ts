import type { ServerHealthMonitor, ServerHealthMonitorSnapshot } from "./server-health-monitor.js";

let activeMonitor: ServerHealthMonitor | null = null;

export function registerServerHealthMonitor(monitor: ServerHealthMonitor | null): void {
  activeMonitor = monitor;
}

export function getServerHealthMonitor(): ServerHealthMonitor | null {
  return activeMonitor;
}

export function getServerHealthMonitorSnapshot(): ServerHealthMonitorSnapshot {
  return activeMonitor?.getSnapshot() ?? {
    enabled: true,
    intervalMs: 120_000,
    status: "unknown",
    label: "Strata (IA local)",
  };
}
