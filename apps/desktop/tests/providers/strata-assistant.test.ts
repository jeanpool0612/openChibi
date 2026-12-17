import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  PET_ASSISTANT_ARCHIVED_CONTEXT_MAX_MESSAGES,
  PET_ASSISTANT_CONVERSATION_ID,
} from "../../src/assistant/pet-assistant-archive.js";
import {
  PetAssistantConversationController,
  friendlyAssistantError,
} from "../../src/assistant/pet-assistant-conversation.js";
import { PetAssistantService } from "../../src/assistant/pet-assistant-service.js";
import { DEFAULT_PET_ASSISTANT_LIMITS } from "../../src/assistant/pet-assistant-types.js";
import { testProviderConfiguration } from "../../src/providers/provider-configuration-test.js";
import { providerPresets } from "../../src/providers/provider-contract.js";
import { HostProviderService } from "../../src/providers/provider-service.js";
import { TextModelClient } from "../../src/providers/text-model-client.js";
import { initializePluginPlatformSettings } from "../../src/state/plugin-platform-settings.js";
import type { PluginSecretsStore } from "../../src/state/plugin-secrets.js";
import { configureProvider } from "./provider-test-helpers.js";

function sseResponse(events: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of events) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

const originalFetch = globalThis.fetch;
const userDataPath = mkdtempSync(join(tmpdir(), "openpets-strata-assistant-"));
const secrets = { get: async () => "strata-secret-token" } as unknown as PluginSecretsStore;

try {
  // 1. Strata preset and compact context limits
  const strataPreset = providerPresets.find((preset) => preset.id === "strata");
  assert.ok(strataPreset, "Strata preset must be registered");
  assert.equal(strataPreset.baseUrl, "http://192.168.1.50:8080/v1");
  assert.equal(strataPreset.model, "inkling-2-mini-sq-15");
  assert.equal(strataPreset.reasoningEffort, "low");
  assert.equal(strataPreset.credentialMode, "required");
  assert.equal(DEFAULT_PET_ASSISTANT_LIMITS.maxConversationTurns, 5);
  assert.equal(PET_ASSISTANT_ARCHIVED_CONTEXT_MAX_MESSAGES, 10);

  initializePluginPlatformSettings(userDataPath);
  configureProvider({
    id: "strata-local",
    label: "Strata (IA local)",
    adapter: "openai-compatible-text",
    model: "inkling-2-mini-sq-15",
    baseUrl: "http://192.168.1.50:8080/v1",
    reasoningEffort: "low",
    secretRef: "strata-local",
  }, "text");

  // 2. SSE streaming ignores reasoning_content, emits only content deltas, and sends reasoning_effort
  const capturedBodies: Array<Record<string, unknown>> = [];
  const streamingClient = new TextModelClient(secrets, {
    fetchImpl: async (_input, init) => {
      capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"Secret chain of thought 1"}}]}\n\n',
        'data: {"choices":[{"delta":{"reasoning_content":"Secret chain of thought 2"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Hola "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Chibi!"}}]}\n\n',
        "data: [DONE]\n\n",
      ]);
    },
  });

  const deltas: string[] = [];
  const streamed = await streamingClient.generate(
    { messages: [{ role: "user", content: "Hola" }], tools: [] },
    new AbortController().signal,
    { onTextDelta: (delta) => deltas.push(delta) },
  );
  assert.deepEqual(deltas, ["Hola ", "Chibi!"]);
  assert.deepEqual(streamed, { type: "text", text: "Hola Chibi!" });
  assert.equal(capturedBodies[0]?.reasoning_effort, "low");
  assert.equal(capturedBodies[0]?.stream, true);

  // 3. SSE streaming assembles fragmented tool_calls cleanly
  const streamedToolsClient = new TextModelClient(secrets, {
    fetchImpl: async () => sseResponse([
      'data: {"choices":[{"delta":{"reasoning_content":"thinking about tool"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","type":"function","function":{"name":"op_fo","arguments":"{\\"min"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"cus","arguments":"utes\\":15}"}}]}}]}\n\n',
      "data: [DONE]\n\n",
    ]),
  });
  const toolResult = await streamedToolsClient.generate(
    { messages: [{ role: "user", content: "focus" }], tools: [] },
    new AbortController().signal,
    { onTextDelta: () => undefined },
  );
  assert.deepEqual(toolResult, {
    type: "tool-calls",
    toolCalls: [{ id: "call-1", name: "op_focus", arguments: { minutes: 15 } }],
  });

  // 4. Fallback when server ignores stream:true and replies with plain JSON
  const jsonFallbackClient = new TextModelClient(secrets, {
    fetchImpl: async () => Response.json({
      choices: [{ message: { reasoning_content: "hidden", content: "Respuesta JSON" } }],
    }),
  });
  const fallbackDeltas: string[] = [];
  const fallbackReply = await jsonFallbackClient.generate(
    { messages: [{ role: "user", content: "hola" }], tools: [] },
    new AbortController().signal,
    { onTextDelta: (delta) => fallbackDeltas.push(delta) },
  );
  assert.deepEqual(fallbackDeltas, ["Respuesta JSON"]);
  assert.deepEqual(fallbackReply, { type: "text", text: "Respuesta JSON" });

  // 5. Concurrency-1 queue serializes simultaneous text requests per profile and honors AbortSignal
  {
    let activeCount = 0;
    let peakCount = 0;
    let unblockFirst!: () => void;
    let markFirstStarted!: () => void;
    const startedFirst = new Promise<void>((resolve) => { markFirstStarted = resolve; });
    const firstGate = new Promise<void>((resolve) => { unblockFirst = resolve; });
    let callNumber = 0;

    const queuedProvider = new HostProviderService(secrets, {
      fetchImpl: async () => {
        callNumber += 1;
        activeCount += 1;
        peakCount = Math.max(peakCount, activeCount);
        if (callNumber === 1) {
          markFirstStarted();
          await firstGate;
        }
        activeCount -= 1;
        return Response.json({ choices: [{ message: { content: `reply-${callNumber}` } }] });
      },
    });
    const snap = await queuedProvider.snapshot("text");
    const first = queuedProvider.json(snap, "/chat/completions", { model: "m", messages: [] }, new AbortController().signal);
    await startedFirst;
    const abortQueued = new AbortController();
    const abortedSecond = queuedProvider.json(snap, "/chat/completions", { model: "m", messages: [] }, abortQueued.signal);
    const third = queuedProvider.json(snap, "/chat/completions", { model: "m", messages: [] }, new AbortController().signal);
    abortQueued.abort();
    await assert.rejects(() => abortedSecond, /cancelled/i);
    unblockFirst();
    await Promise.all([first, third]);
    assert.equal(peakCount, 1, "local openai-compatible-text requests must serialize with concurrency 1");
    assert.equal(callNumber, 2);
  }

  // 6. Local /health probe fails fast when unreachable and connectivity test forces reasoning_effort: "none"
  {
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url === "http://192.168.1.50:8080/health") {
        throw new TypeError("fetch failed");
      }
      throw new Error("Should not call chat/completions when /health is unreachable");
    };
    await assert.rejects(
      () => testProviderConfiguration({
        id: "strata-down",
        label: "Strata",
        adapter: "openai-compatible-text",
        model: "inkling-2-mini-sq-15",
        baseUrl: "http://192.168.1.50:8080/v1",
        reasoningEffort: "low",
      }, "secret"),
      /No se pudo conectar con el servidor/,
    );

    const testRequestBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url === "http://192.168.1.50:8080/health") {
        return new Response("ok", { status: 200 });
      }
      testRequestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ choices: [{ message: { content: "connected" } }] });
    };
    const testResult = await testProviderConfiguration({
      id: "strata-up",
      label: "Strata",
      adapter: "openai-compatible-text",
      model: "inkling-2-mini-sq-15",
      baseUrl: "http://192.168.1.50:8080/v1",
      reasoningEffort: "low",
    }, "secret");
    assert.deepEqual(testResult, { kind: "text", detail: "connected" });
    assert.equal(testRequestBodies[0]?.reasoning_effort, "none");
  }

  // 7. PetAssistantService + ConversationProjection streams partial deltas without duplicating final item
  {
    const snapshots: Array<{ activity: string; partial?: boolean; text?: string; count: number }> = [];
    const service = new PetAssistantService(
      {
        generate: async (_req, _signal, options) => {
          options?.onTextDelta?.("¡Hola ");
          options?.onTextDelta?.("mundo!");
          return { type: "text", text: "¡Hola mundo!" };
        },
      },
      { snapshot: () => ({ capabilities: [] }), execute: async () => ({ ok: true, result: {} }) },
    );
    const controller = new PetAssistantConversationController(service, PET_ASSISTANT_CONVERSATION_ID);
    controller.subscribe(({ snapshot }) => {
      const assistantItems = snapshot.items.filter((item) => item.kind === "message" && item.role === "assistant");
      const last = assistantItems[assistantItems.length - 1];
      snapshots.push({
        activity: snapshot.activity,
        partial: last?.kind === "message" ? last.partial : undefined,
        text: last?.kind === "message" ? last.text : undefined,
        count: assistantItems.length,
      });
    });

    const result = await controller.sendTypedMessage("Di hola");
    assert.equal(result.status, "completed");
    assert.ok(snapshots.some((s) => s.activity === "responding" && s.partial === true && s.text === "¡Hola "));
    assert.ok(snapshots.some((s) => s.activity === "responding" && s.partial === true && s.text === "¡Hola mundo!"));
    const finalItems = controller.getSnapshot().items.filter((item) => item.kind === "message" && item.role === "assistant");
    assert.equal(finalItems.length, 1, "final transcript must replace partial streaming bubble in place");
    assert.equal(finalItems[0]?.kind === "message" ? finalItems[0].text : "", "¡Hola mundo!");
    assert.equal(finalItems[0]?.kind === "message" ? finalItems[0].partial : true, undefined);
    controller.dispose();
    await service.stop();
  }

  // 8. Friendly Spanish error mapping never leaks raw details
  assert.match(friendlyAssistantError("Text model request timed out."), /tardó demasiado/);
  assert.match(friendlyAssistantError("fetch failed: ECONNREFUSED 192.168.1.50:8080"), /Strata esté encendido/);
  assert.match(friendlyAssistantError("Provider request failed with HTTP 401."), /clave de API/);
  assert.equal(friendlyAssistantError("secret-token-xyz leaked").includes("secret-token-xyz"), false);
} finally {
  globalThis.fetch = originalFetch;
  rmSync(userDataPath, { recursive: true, force: true });
}

console.log("strata-assistant tests passed.");
