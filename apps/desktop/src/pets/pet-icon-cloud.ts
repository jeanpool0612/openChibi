import { escapeHtml } from "../shared/html-document.js";
import type { PetStatusBadgeReaction, PetTransientDisplay } from "./pet-window-types.js";

/**
 * Minimalist text-free icon clouds shown above Chibi for Assistant status and
 * desktop notices. Wellness plugin cards and pinned HUDs continue to use the
 * standard plugin bubble renderer.
 */
export type PetCloudIcon = "thinking" | "listening" | "attention" | "warning" | "done" | "heart" | "error" | "sleep";

const cloudIconLabels: Readonly<Record<PetCloudIcon, string>> = {
  thinking: "Pensando",
  listening: "Escuchando — habla ahora",
  attention: "Chibi tiene un mensaje — haz clic para abrir el chat",
  warning: "Aviso importante — haz clic para ver detalles",
  done: "Terminado",
  heart: "Chibi está contento",
  error: "Ha ocurrido un error — haz clic para ver detalles",
  sleep: "Durmiendo — haz clic para despertar",
};

const cloudGlyphSvg: Readonly<Record<PetCloudIcon, string>> = {
  thinking:
    '<circle class="cloud-dot cloud-dot-1" cx="-14" cy="0" r="4.2" fill="#111111"/>'
    + '<circle class="cloud-dot cloud-dot-2" cx="0" cy="0" r="4.2" fill="#111111"/>'
    + '<circle class="cloud-dot cloud-dot-3" cx="14" cy="0" r="4.2" fill="#111111"/>',
  listening:
    '<rect x="-5.5" y="-14" width="11" height="17" rx="5.5" fill="#111111"/>'
    + '<path d="M -11 -1 A 11 11 0 0 0 11 -1" fill="none" stroke="#111111" stroke-width="3.2" stroke-linecap="round"/>'
    + '<path d="M 0 10 L 0 15 M -6 15 L 6 15" fill="none" stroke="#111111" stroke-width="3.2" stroke-linecap="round"/>',
  attention:
    '<path d="M 0 -13 L 0 3" stroke="#111111" stroke-width="5.2" stroke-linecap="round"/>'
    + '<circle cx="0" cy="11.5" r="3.4" fill="#111111"/>',
  warning:
    '<path d="M 0 -13 L 14.5 11.5 L -14.5 11.5 Z" fill="none" stroke="#111111" stroke-width="3.4" stroke-linejoin="round"/>'
    + '<path d="M 0 -4.5 L 0 3" stroke="#111111" stroke-width="3" stroke-linecap="round"/>'
    + '<circle cx="0" cy="7.8" r="1.8" fill="#111111"/>',
  done:
    '<path d="M -11.5 1 L -3 9.5 L 13 -8.5" fill="none" stroke="#111111" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round"/>',
  heart:
    '<path d="M 0 11 C -14 1.5, -16 -9.5, -7.8 -12.5 C -3 -14, 0 -9.5, 0 -7 C 0 -9.5, 3 -14, 7.8 -12.5 C 16 -9.5, 14 1.5, 0 11 Z" fill="#111111"/>',
  error:
    '<path d="M -9.5 -9.5 L 9.5 9.5 M 9.5 -9.5 L -9.5 9.5" stroke="#111111" stroke-width="4.8" stroke-linecap="round"/>',
  sleep:
    '<path class="cloud-zzz cloud-zzz-1" d="M -20 -6 L -6 -6 L -20 10 L -6 10" fill="none" stroke="#111111" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>'
    + '<path class="cloud-zzz cloud-zzz-2" d="M 0 -9 L 11 -9 L 0 3 L 11 3" fill="none" stroke="#111111" stroke-width="3.0" stroke-linecap="round" stroke-linejoin="round"/>'
    + '<path class="cloud-zzz cloud-zzz-3" d="M 15 -13 L 23 -13 L 15 -4 L 23 -4" fill="none" stroke="#111111" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>',
};

/** Resolve which minimalist icon cloud represents a host/assistant transient display or status badge. */
export function resolvePetCloudIcon(
  display: PetTransientDisplay | null,
  badgeReaction: PetStatusBadgeReaction | null,
  paused: boolean,
): PetCloudIcon | null {
  if (paused) return null;
  if (display?.cloudIcon) return display.cloudIcon;

  const reaction = display?.reaction ?? badgeReaction ?? undefined;
  if (reaction) {
    if (reaction === "thinking" || reaction === "working" || reaction === "running" || reaction === "editing" || reaction === "testing") {
      return "thinking";
    }
    if (reaction === "waiting") return "attention";
    if (reaction === "success") return "done";
    if (reaction === "celebrating" || reaction === "waving") return "heart";
    if (reaction === "error") return "error";
  }

  if (display?.message || display?.reactionMessage) {
    return "attention";
  }
  return null;
}

/** Render the crisp white-with-black-outline thought cloud SVG overlay. */
export function createPetIconCloudMarkup(
  icon: PetCloudIcon,
  options: { readonly dismissToken?: string; readonly openChatOnClick?: boolean },
): string {
  const dismissAttr = options.dismissToken ? ` data-dismiss-token="${escapeHtml(options.dismissToken)}"` : "";
  const openChatAttr = options.openChatOnClick ? ' data-bubble-open-chat="true"' : "";
  const label = escapeHtml(cloudIconLabels[icon]);
  const svg = [
    '<svg class="pet-cloud-svg" viewBox="0 0 108 92" width="76" height="65" aria-hidden="true" focusable="false">',
    '  <circle cx="46" cy="83" r="4.2" fill="#FFFFFF" stroke="#111111" stroke-width="2.8"/>',
    '  <circle cx="52" cy="72" r="6.5" fill="#FFFFFF" stroke="#111111" stroke-width="2.8"/>',
    '  <path d="M 24 57 C 10 57, 6 40, 18 30 C 15 15, 34 6, 48 13 C 56 3, 79 6, 82 21 C 98 23, 102 43, 90 52 C 87 59, 76 60, 67 58 C 57 62, 40 62, 33 57 Z" fill="#FFFFFF" stroke="#111111" stroke-width="3.6" stroke-linejoin="round" stroke-linecap="round"/>',
    `  <g transform="translate(54, 34)">${cloudGlyphSvg[icon]}</g>`,
    "</svg>",
  ].join("");

  return `<div class="bubble is-icon-cloud is-cloud-${icon}" role="status" aria-live="polite" aria-label="${label}" title="${label}"${dismissAttr}${openChatAttr}>${svg}</div>`;
}
