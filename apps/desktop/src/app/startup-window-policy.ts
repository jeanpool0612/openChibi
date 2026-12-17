/**
 * Pure launch visibility rules for Chibi Desk startup and second-instance handling.
 */

export interface StartupLoginItemState {
  readonly wasOpenedAtLogin?: boolean;
  readonly wasOpenedAsHidden?: boolean;
}

const hiddenLaunchFlags = new Set(["--hidden", "--autostart", "--minimized"]);

/** Returns true when command-line arguments explicitly request a background/tray-only launch. */
export function isHiddenLaunchArgv(argv: readonly string[]): boolean {
  return argv.some((arg) => hiddenLaunchFlags.has(arg.trim().toLowerCase()));
}

/**
 * Normal user launches (Start Menu, Windows Search, desktop shortcut, installer runAfterFinish)
 * open the Control Center window. Background autostart or explicit `--hidden` launches stay in tray.
 */
export function shouldOpenControlCenterOnStartup(
  argv: readonly string[],
  loginItem: StartupLoginItemState = {},
  hasExplicitStartupDeepLink = false,
): boolean {
  if (hasExplicitStartupDeepLink) return false;
  if (isHiddenLaunchArgv(argv)) return false;
  if (loginItem.wasOpenedAtLogin || loginItem.wasOpenedAsHidden) return false;
  return true;
}
