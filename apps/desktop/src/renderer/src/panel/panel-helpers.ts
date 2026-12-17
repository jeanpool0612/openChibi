import type {
  ControlCenterArchivedMessage,
  ControlCenterPanelSummary,
} from "../../../ipc/control-center-ipc-contract.js";

export interface ReactionMixEntry {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly share: number;
  readonly color: string;
}

export interface CompanionActivityEntry {
  readonly petId: string;
  readonly name: string;
  readonly count: number;
  readonly percent: number;
}

export interface RecentConversationSummary {
  readonly conversationId: string;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly messageCount: number;
  readonly userPreview: string;
  readonly assistantPreview: string;
}

const reactionLabelsEs: Readonly<Record<string, string>> = {
  idle: "En reposo",
  working: "Trabajando",
  thinking: "Pensando",
  done: "Completado",
  error: "Error",
  celebrating: "Celebrando",
  waving: "Saludando",
  greeting: "Saludando",
  sleeping: "Durmiendo",
  waiting: "Esperando",
  listening: "Escuchando",
  talking: "Hablando",
  acknowledge: "Atento",
  alert: "Alerta",
  curious: "Curioso",
};

const reactionPalette = [
  "#3b5bfd",
  "#6366f1",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
];

export function formatReactionLabel(key: string): string {
  return reactionLabelsEs[key] ?? key;
}

export function buildReactionMix(
  reactionCounts: Readonly<Record<string, number>>,
): readonly ReactionMixEntry[] {
  const entries = Object.entries(reactionCounts)
    .filter(([, count]) => typeof count === "number" && Number.isFinite(count) && count > 0)
    .sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  if (total <= 0) return [];
  return entries.slice(0, 6).map(([key, count], index) => ({
    key,
    label: formatReactionLabel(key),
    count,
    share: count / total,
    color: reactionPalette[index % reactionPalette.length] ?? "#3b5bfd",
  }));
}

export function buildCompanionActivityList(
  perPetActivityCounts: Readonly<Record<string, number>>,
  petNamesById: ReadonlyMap<string, string>,
  fallbackPrimary?: { readonly id: string; readonly name: string },
): readonly CompanionActivityEntry[] {
  const entries = Object.entries(perPetActivityCounts)
    .filter(([, count]) => typeof count === "number" && Number.isFinite(count) && count > 0)
    .sort((a, b) => b[1] - a[1]);

  if (entries.length === 0) {
    if (!fallbackPrimary) return [];
    return [{
      petId: fallbackPrimary.id,
      name: fallbackPrimary.name,
      count: 0,
      percent: 0,
    }];
  }

  const max = entries[0]![1];
  return entries.slice(0, 4).map(([petId, count]) => ({
    petId,
    name: petNamesById.get(petId) ?? petId,
    count,
    percent: max > 0 ? Math.max(8, Math.round((count / max) * 100)) : 0,
  }));
}

export function resolveMostActiveCompanion(
  perPetActivityCounts: Readonly<Record<string, number>>,
  petNamesById: ReadonlyMap<string, string>,
  fallbackName: string,
): { readonly name: string; readonly count: number } {
  const entries = Object.entries(perPetActivityCounts)
    .filter(([, count]) => typeof count === "number" && Number.isFinite(count) && count > 0)
    .sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) {
    return { name: fallbackName, count: 0 };
  }
  const [topId, topCount] = entries[0]!;
  return {
    name: petNamesById.get(topId) ?? topId,
    count: topCount,
  };
}

function clipText(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

/**
 * Groups archived messages by `conversationId`, returning the most recently
 * updated conversations first with compact previews of the latest exchange.
 */
export function summarizeRecentConversations(
  messages: readonly ControlCenterArchivedMessage[],
  limit = 4,
): readonly RecentConversationSummary[] {
  if (messages.length === 0) return [];
  const buckets = new Map<string, ControlCenterArchivedMessage[]>();
  for (const message of messages) {
    const bucket = buckets.get(message.conversationId);
    if (bucket) bucket.push(message);
    else buckets.set(message.conversationId, [message]);
  }

  const summaries: RecentConversationSummary[] = [];
  for (const [conversationId, items] of buckets.entries()) {
    const ordered = [...items].sort((a, b) => a.createdAt - b.createdAt);
    const first = ordered[0]!;
    const last = ordered[ordered.length - 1]!;
    const latestUser = [...ordered].reverse().find((item) => item.role === "user");
    const latestAssistant = [...ordered].reverse().find((item) => item.role === "assistant");
    summaries.push({
      conversationId,
      startedAt: first.createdAt,
      updatedAt: last.createdAt,
      messageCount: ordered.length,
      userPreview: latestUser ? clipText(latestUser.text, 92) : "Conversación sin mensaje del usuario",
      assistantPreview: latestAssistant ? clipText(latestAssistant.text, 120) : "Esperando respuesta de Chibi…",
    });
  }

  return summaries
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, Math.max(1, limit));
}

export function resolveLatestActivityTimestamp(
  summary: ControlCenterPanelSummary | null,
  conversations: readonly RecentConversationSummary[],
): number | null {
  const candidates: number[] = [];
  if (summary?.activity.lastActivityAt && summary.activity.lastActivityAt > 0) {
    candidates.push(summary.activity.lastActivityAt);
  }
  if (conversations[0]?.updatedAt && conversations[0].updatedAt > 0) {
    candidates.push(conversations[0].updatedAt);
  }
  if (candidates.length === 0) return null;
  return Math.max(...candidates);
}
