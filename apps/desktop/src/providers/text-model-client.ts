import type { PluginSecretsStore } from "../state/plugin-secrets.js";
import { HostProviderService, type HostProviderOperations, type ProviderOperationSnapshot } from "./provider-service.js";
import { byteLength, cloneAndFreeze, isPlainObject, isStrictJsonObject } from "../shared/pet-assistant-json.js";
import type {
  AssistantJsonObject,
  PetAssistantMessage,
  PetAssistantTextModel,
  PetAssistantTextModelGenerateOptions,
  PetAssistantTextModelRequest,
  PetAssistantTextModelResponse,
  PetAssistantToolCall,
} from "../assistant/pet-assistant-types.js";
import type { ProviderReasoningEffort } from "./provider-contract.js";

export const TEXT_MODEL_DEFAULT_TIMEOUT_MS = 180_000;
export const TEXT_MODEL_MAX_REQUEST_BYTES = 256 * 1024;
export const TEXT_MODEL_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export type TextModelClientOptions = {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxRequestBytes?: number;
  readonly maxResponseBytes?: number;
};

export class TextModelClient implements PetAssistantTextModel {
  readonly #provider: HostProviderOperations;
  readonly #timeoutMs: number;
  readonly #maxRequestBytes: number;
  readonly #maxResponseBytes: number;
  #snapshotPromise: Promise<ProviderOperationSnapshot> | null = null;

  constructor(secretsOrProvider: PluginSecretsStore | HostProviderOperations, options: TextModelClientOptions = {}) {
    this.#provider = "snapshot" in secretsOrProvider
      ? secretsOrProvider
      : new HostProviderService(secretsOrProvider, { ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}), timeoutMs: options.timeoutMs });
    this.#timeoutMs = positiveInteger(options.timeoutMs ?? TEXT_MODEL_DEFAULT_TIMEOUT_MS, "text model timeout");
    this.#maxRequestBytes = positiveInteger(options.maxRequestBytes ?? TEXT_MODEL_MAX_REQUEST_BYTES, "text model request limit");
    this.#maxResponseBytes = positiveInteger(options.maxResponseBytes ?? TEXT_MODEL_MAX_RESPONSE_BYTES, "text model response limit");
  }

  async generate(
    request: PetAssistantTextModelRequest,
    signal: AbortSignal,
    options?: PetAssistantTextModelGenerateOptions,
  ): Promise<PetAssistantTextModelResponse> {
    validateRequest(request);
    const snapshot = this.#snapshotPromise ??= this.#provider.snapshot("text");
    const provider = await snapshot;
    const model = provider.profile.model;

    if (provider.profile.adapter === "anthropic-text") {
      const body = encodeAnthropicRequest(request, model);
      return decodeAnthropicResponse(await this.#request(provider, "/v1/messages", body, signal));
    }
    const reasoningEffort = provider.profile.adapter === "openai-compatible-text"
      ? provider.profile.reasoningEffort
      : undefined;
    const body = encodeOpenAiRequest(request, model, reasoningEffort);
    if (provider.profile.adapter === "openai-compatible-text" && options?.onTextDelta) {
      return this.#streamOpenAi(provider, "/chat/completions", body, signal, options.onTextDelta);
    }
    return decodeOpenAiResponse(await this.#request(provider, "/chat/completions", body, signal));
  }

  async #streamOpenAi(
    snapshot: ProviderOperationSnapshot,
    path: string,
    body: AssistantJsonObject,
    signal: AbortSignal,
    onTextDelta: (delta: string) => void,
  ): Promise<PetAssistantTextModelResponse> {
    let serialized: string;
    try { serialized = JSON.stringify(body); } catch { throw new Error("Text model request is not JSON-compatible."); }
    if (byteLength(serialized) > this.#maxRequestBytes) throw new Error("Text model request is too large.");

    let fullText = "";
    let nonStreamingResponse: unknown | undefined;
    const streamedToolCalls = new Map<number, { id: string; name: string; arguments: string }>();
    let totalBytes = 0;

    try {
      await this.#provider.stream(
        snapshot,
        path,
        body,
        (raw) => {
          const trimmed = raw.trim();
          if (!trimmed || trimmed === "[DONE]") return;
          let parsed: unknown;
          try { parsed = JSON.parse(trimmed); } catch { return; }
          if (!isPlainObject(parsed) || !Array.isArray(parsed.choices) || parsed.choices.length === 0) return;
          const choice = parsed.choices[0];
          if (!isPlainObject(choice)) return;

          // Fallback if server ignored `stream: true` and returned a complete non-streaming JSON message.
          if (isPlainObject(choice.message)) {
            nonStreamingResponse = parsed;
            return;
          }

          const delta = isPlainObject(choice.delta) ? choice.delta : null;
          if (!delta) return;

          // Intentionally ignore `delta.reasoning_content` so private chain-of-thought
          // never leaks into visible assistant output; keep waiting until real `content` arrives.
          if (typeof delta.content === "string" && delta.content.length > 0) {
            totalBytes += byteLength(delta.content);
            if (totalBytes > this.#maxResponseBytes) {
              throw new Error("Text model response is too large.");
            }
            fullText += delta.content;
            onTextDelta(delta.content);
          }

          if (Array.isArray(delta.tool_calls)) {
            for (const entry of delta.tool_calls) {
              if (!isPlainObject(entry)) continue;
              const index = typeof entry.index === "number" && Number.isInteger(entry.index) && entry.index >= 0
                ? entry.index
                : streamedToolCalls.size;
              const current = streamedToolCalls.get(index) ?? { id: "", name: "", arguments: "" };
              if (typeof entry.id === "string" && entry.id.length > 0) current.id = entry.id;
              if (isPlainObject(entry.function)) {
                if (typeof entry.function.name === "string" && entry.function.name.length > 0) {
                  current.name += entry.function.name;
                }
                if (typeof entry.function.arguments === "string" && entry.function.arguments.length > 0) {
                  current.arguments += entry.function.arguments;
                }
              }
              streamedToolCalls.set(index, current);
            }
          }
        },
        signal,
      );
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined;
      if (code === "provider.cancelled") throw new Error("Text model request was cancelled.");
      if (code === "provider.timeout") throw new Error("Text model request timed out.");
      throw error;
    }

    if (nonStreamingResponse !== undefined) {
      const decoded = decodeOpenAiResponse(nonStreamingResponse);
      if (decoded.type === "text" && decoded.text.length > 0) onTextDelta(decoded.text);
      return decoded;
    }

    if (streamedToolCalls.size > 0) {
      const ordered = [...streamedToolCalls.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, call]) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: call.arguments },
        }));
      return {
        type: "tool-calls",
        ...(fullText === "" ? {} : { text: fullText }),
        toolCalls: decodeOpenAiToolCalls(ordered),
      };
    }

    if (fullText.trim() === "") throw new Error("Text model returned no assistant text.");
    return { type: "text", text: fullText };
  }

  async #request(snapshot: ProviderOperationSnapshot, path: string, body: AssistantJsonObject, signal: AbortSignal): Promise<unknown> {
    let serialized: string;
    try { serialized = JSON.stringify(body); } catch { throw new Error("Text model request is not JSON-compatible."); }
    if (byteLength(serialized) > this.#maxRequestBytes) throw new Error("Text model request is too large.");
    try { return await this.#provider.json(snapshot, path, body, signal, this.#maxResponseBytes); }
    catch (error) {
      const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined;
      if (code === "provider.cancelled") throw new Error("Text model request was cancelled.");
      if (code === "provider.timeout") throw new Error("Text model request timed out.");
      throw error;
    }
  }

  /** Pet Assistant calls this once per turn so settings edits cannot change a turn mid-loop. */
  async beginOperation(): Promise<TextModelClient> {
    const operation = new TextModelClient(this.#provider, { timeoutMs: this.#timeoutMs, maxRequestBytes: this.#maxRequestBytes, maxResponseBytes: this.#maxResponseBytes });
    operation.#snapshotPromise = this.#provider.snapshot("text");
    await operation.#snapshotPromise;
    return operation;
  }
}

export function createTextModelClient(secrets: PluginSecretsStore, options?: TextModelClientOptions): TextModelClient {
  return new TextModelClient(secrets, options);
}

function encodeOpenAiRequest(
  request: PetAssistantTextModelRequest,
  model: string,
  reasoningEffort?: ProviderReasoningEffort,
): AssistantJsonObject {
  const payload: AssistantJsonObject = {
    model,
    messages: request.messages.map((message) => encodeOpenAiMessage(message)),
  };
  if (reasoningEffort !== undefined) {
    payload.reasoning_effort = reasoningEffort;
  }
  if (request.tools.length > 0) {
    payload.tools = request.tools.map((tool) => ({
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
    }));
  }
  return payload;
}

function encodeOpenAiMessage(message: PetAssistantMessage): AssistantJsonObject {
  if (message.role === "system" || message.role === "user") {
    return { role: message.role, content: message.content };
  }
  if (message.role === "assistant") {
    return {
      role: "assistant",
      content: message.content ?? null,
      ...(message.toolCalls
        ? {
            tool_calls: message.toolCalls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            })),
          }
        : {}),
    };
  }
  return { role: "tool", tool_call_id: message.toolCallId, name: message.name, content: JSON.stringify(message.result) };
}

function encodeAnthropicRequest(request: PetAssistantTextModelRequest, model: string): AssistantJsonObject {
  const system = request.messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");
  const encodedMessages = encodeAnthropicMessages(
    request.messages.filter((message): message is Exclude<PetAssistantMessage, { readonly role: "system" }> => message.role !== "system"),
  );
  const payload: AssistantJsonObject = {
    model,
    max_tokens: 4096,
    ...(system ? { system } : {}),
    messages: encodedMessages,
  };
  if (request.tools.length > 0) {
    payload.tools = request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
    }));
  }
  return payload;
}

/**
 * Anthropic requires all `tool_result` blocks responding to one `tool_use` turn
 * to be grouped inside a single `role: "user"` message rather than consecutive
 * user messages.
 */
function encodeAnthropicMessages(
  messages: readonly Exclude<PetAssistantMessage, { readonly role: "system" }>[],
): AssistantJsonObject[] {
  const encoded: AssistantJsonObject[] = [];
  let pendingToolResults: AssistantJsonObject[] = [];
  const flushToolResults = () => {
    if (pendingToolResults.length === 0) return;
    encoded.push({ role: "user", content: pendingToolResults });
    pendingToolResults = [];
  };

  for (const message of messages) {
    if (message.role === "tool") {
      pendingToolResults.push({
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: JSON.stringify(message.result),
        ...(message.result.status === "completed" ? {} : { is_error: true }),
      });
      continue;
    }
    flushToolResults();
    if (message.role === "user") {
      encoded.push({ role: "user", content: message.content });
      continue;
    }
    if (message.toolCalls) {
      const content: AssistantJsonObject[] = [];
      if (message.content !== undefined && message.content !== "") {
        content.push({ type: "text", text: message.content });
      }
      for (const call of message.toolCalls) {
        content.push({ type: "tool_use", id: call.id, name: call.name, input: call.arguments });
      }
      encoded.push({ role: "assistant", content });
    } else {
      encoded.push({ role: "assistant", content: message.content });
    }
  }

  flushToolResults();
  return encoded;
}

function decodeOpenAiResponse(value: unknown): PetAssistantTextModelResponse {
  const root = record(value, "Text model returned an invalid OpenAI response.");
  if (!Array.isArray(root.choices) || root.choices.length !== 1) throw new Error("Text model returned an invalid OpenAI response.");
  const choice = record(root.choices[0], "Text model returned an invalid OpenAI choice.");
  const message = record(choice.message, "Text model returned an invalid OpenAI message.");
  if (message.content !== undefined && message.content !== null && typeof message.content !== "string") throw new Error("Text model returned invalid OpenAI message content.");
  const rawCalls = message.tool_calls;
  if (rawCalls !== undefined && rawCalls !== null) {
    if (!Array.isArray(rawCalls)) throw new Error("Text model returned invalid OpenAI tool calls.");
    if (rawCalls.length > 0) {
      return {
        type: "tool-calls",
        ...(message.content === undefined || message.content === null || message.content === "" ? {} : { text: message.content }),
        toolCalls: decodeOpenAiToolCalls(rawCalls),
      };
    }
  }
  if (typeof message.content !== "string" || message.content.trim() === "") throw new Error("Text model returned no assistant text.");
  return { type: "text", text: message.content };
}

function decodeOpenAiToolCalls(value: readonly unknown[]): readonly PetAssistantToolCall[] {
  const ids = new Set<string>();
  return value.map((entry) => {
    const call = record(entry, "Text model returned an invalid OpenAI tool call.");
    if (typeof call.id !== "string" || call.id.trim() === "" || ids.has(call.id)) throw new Error("Text model returned missing or duplicate tool-call ids.");
    const fn = record(call.function, "Text model returned an invalid OpenAI function call.");
    if (typeof fn.name !== "string" || fn.name.trim() === "" || typeof fn.arguments !== "string") throw new Error("Text model returned malformed tool-call arguments.");
    const args = parseArguments(fn.arguments);
    ids.add(call.id);
    return Object.freeze({ id: call.id, name: fn.name, arguments: args });
  });
}

function decodeAnthropicResponse(value: unknown): PetAssistantTextModelResponse {
  const root = record(value, "Text model returned an invalid Anthropic response.");
  if (!Array.isArray(root.content) || root.content.length === 0) throw new Error("Text model returned an invalid Anthropic response.");
  let text = "";
  let hasText = false;
  const calls: PetAssistantToolCall[] = [];
  const ids = new Set<string>();
  for (const entry of root.content) {
    const block = record(entry, "Text model returned an invalid Anthropic content block.");
    if (block.type === "text") {
      if (typeof block.text !== "string") throw new Error("Text model returned malformed Anthropic text.");
      hasText = true;
      text += block.text;
    } else if (block.type === "tool_use") {
      if (typeof block.id !== "string" || block.id.trim() === "" || ids.has(block.id) || typeof block.name !== "string" || block.name.trim() === "") throw new Error("Text model returned missing or duplicate tool-call ids.");
      if (!isPlainObject(block.input)) throw new Error("Text model returned malformed tool-call arguments.");
      ids.add(block.id);
      calls.push(Object.freeze({ id: block.id, name: block.name, arguments: cloneAndFreeze(block.input) }));
    } else if (block.type === "thinking" || block.type === "redacted_thinking") {
      // Adaptive-thinking models may include private reasoning before the reply.
      continue;
    } else {
      throw new Error("Text model returned an unsupported Anthropic content block.");
    }
  }
  if (calls.length > 0) return { type: "tool-calls", ...(hasText ? { text } : {}), toolCalls: Object.freeze(calls) };
  if (text.trim() === "") throw new Error("Text model returned no assistant text.");
  return { type: "text", text };
}

function validateRequest(request: PetAssistantTextModelRequest): void {
  if (!request || !Array.isArray(request.messages) || !Array.isArray(request.tools)) throw new Error("Text model request is malformed.");
  for (const message of request.messages) {
    if (!message || typeof message !== "object") throw new Error("Text model request contains a malformed message.");
    if (message.role === "system" || message.role === "user") {
      if (typeof message.content !== "string") throw new Error("Text model request contains malformed message content.");
    } else if (message.role === "assistant") {
      if (message.content !== undefined && typeof message.content !== "string") throw new Error("Text model request contains malformed assistant content.");
      const ids = new Set<string>();
      for (const call of message.toolCalls ?? []) validateCall(call, ids);
    } else if (message.role === "tool") {
      if (typeof message.toolCallId !== "string" || message.toolCallId.trim() === "" || typeof message.name !== "string" || message.name.trim() === "") throw new Error("Text model request contains malformed tool result.");
      if (!isStrictJsonObject(message.result)) throw new Error("Text model request contains malformed tool result.");
    } else throw new Error("Text model request contains an unsupported message role.");
  }
  for (const tool of request.tools) {
    if (!tool || typeof tool.name !== "string" || tool.name.trim() === "" || typeof tool.description !== "string" || !isStrictJsonObject(tool.inputSchema)) throw new Error("Text model request contains a malformed tool.");
  }
}

function validateCall(call: PetAssistantToolCall, ids: Set<string>): void {
  if (!call || typeof call.id !== "string" || call.id.trim() === "" || ids.has(call.id) || typeof call.name !== "string" || call.name.trim() === "" || !isStrictJsonObject(call.arguments)) throw new Error("Text model request contains malformed or duplicate tool calls.");
  ids.add(call.id);
}

function parseArguments(value: string): AssistantJsonObject {
  if (value.trim() === "") {
    return Object.freeze({});
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("Text model returned malformed tool-call arguments.");
  }
  if (!isPlainObject(parsed)) throw new Error("Text model returned malformed tool-call arguments.");
  return cloneAndFreeze(parsed);
}

function record(value: unknown, message: string): Record<string, unknown> {
  if (!isPlainObject(value)) throw new Error(message);
  return value;
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1) throw new Error(`Invalid ${label}.`);
  return value;
}
