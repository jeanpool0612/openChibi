import assert from "node:assert/strict";

import {
  defaultPetAssistantPersonality,
  isLegacyUpstreamPetName,
  normalizePetAssistantPersonality,
  upgradeLegacyUpstreamPersonality,
} from "../../src/assistant/pet-assistant-personality.js";
import { createPetAssistantService } from "../../src/assistant/pet-assistant-service.js";
import { PET_ASSISTANT_HOST_RULES } from "../../src/assistant/pet-assistant-types.js";
import { normalizeCompanions } from "../../src/state/companion-state.js";
import { probeProviderEndpointHealth } from "../../src/providers/provider-health.js";
import { isLoopbackEndpointUrl } from "../../src/renderer/src/settings/providers/types.js";
import type { OpenAiCompatibleTextProfile } from "../../src/providers/provider-contract.js";

// 1. Spanish default personality & host rules with active pet name
assert.match(PET_ASSISTANT_HOST_RULES, /Responde siempre en el idioma del usuario; por defecto, español de España\./);
assert.match(PET_ASSISTANT_HOST_RULES, /Chibi Desk/);
assert.match(defaultPetAssistantPersonality.style, /Responde siempre en el idioma del usuario; por defecto, español de España\./);

{
  // Legacy OpenPets default personality upgrades automatically to Chibi Spanish-of-Spain
  const legacy = normalizePetAssistantPersonality({
    petName: "OpenPets",
    tone: "Warm and clear",
    style: "Friendly, grounded, and helpful.",
    ownerAddress: "there",
    responseLength: "balanced",
  });
  const upgraded = upgradeLegacyUpstreamPersonality(legacy, "Chibi");
  assert.deepEqual(upgraded, defaultPetAssistantPersonality);
  assert.equal(isLegacyUpstreamPetName("OpenPets"), true);
  assert.equal(isLegacyUpstreamPetName("Chibi"), false);

  // User-customized personality is preserved untouched
  const custom = normalizePetAssistantPersonality({
    petName: "Michi",
    tone: "Formal y técnico",
    style: "Responde con precisión técnica.",
    ownerAddress: "usted",
    responseLength: "detailed",
  });
  assert.deepEqual(upgradeLegacyUpstreamPersonality(custom, "Chibi"), custom);
}

{
  // Companion displayName "OpenPets" is automatically migrated to the pet's real name ("Chibi")
  const snap = normalizeCompanions(
    {
      primaryCompanionId: "11111111-1111-4111-8111-111111111111",
      companions: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          petId: "chibi-cat-motion",
          displayName: "OpenPets",
          visible: true,
          roamingEnabled: false,
          position: null,
          personality: {
            petName: "OpenPets",
            tone: "Warm and clear",
            style: "Friendly, grounded, and helpful.",
            ownerAddress: "there",
            responseLength: "balanced",
          },
        },
      ],
      pluginPresenters: {},
    },
    [{ id: "chibi-cat-motion", displayName: "Chibi" }],
    {
      defaultPetId: "chibi-cat-motion",
      visible: true,
      pinnedPets: [],
      positions: {},
      personality: defaultPetAssistantPersonality,
    },
    () => "22222222-2222-4222-8222-222222222222",
  );
  assert.equal(snap.companions[0]?.displayName, "Chibi");
  assert.equal(snap.companions[0]?.personality.petName, "Chibi");
  assert.match(snap.companions[0]?.personality.style ?? "", /español de España/);
}

{
  // Active companion name is injected into the assistant system prompt
  let capturedSystem = "";
  const assistant = createPetAssistantService(
    {
      async generate(req) {
        capturedSystem = req.messages[0]?.role === "system" ? req.messages[0].content : "";
        return { type: "text", text: "¡Hola!" };
      },
    },
    {
      snapshot: () => ({ capabilities: [] }),
      execute: async () => ({ ok: false, error: { message: "unused" } }),
    },
    {
      compositionProvider: () => ({
        personality: { ...defaultPetAssistantPersonality, petName: "Chibi" },
      }),
    },
  );
  await assistant.startTurn("conv-1", "Hola");
  assert.match(capturedSystem, /Tu nombre como mascota activa es "Chibi"/);
  assert.match(capturedSystem, /Responde siempre en el idioma del usuario; por defecto, español de España\./);
}

// 3. Real /health probe (never reports false "ready" when server is down)
const strataProfile: OpenAiCompatibleTextProfile = {
  id: "strata",
  label: "Strata (IA local)",
  adapter: "openai-compatible-text",
  model: "inkling-2-mini-sq-15",
  baseUrl: "http://192.168.1.50:8080/v1",
};

{
  // /health 200 -> ready
  const probedUrls: string[] = [];
  const okRes = await probeProviderEndpointHealth(strataProfile, "secret-key", async (input) => {
    probedUrls.push(String(input));
    return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
  });
  assert.equal(okRes.state, "ready");
  assert.equal(okRes.reachable, true);
  assert.deepEqual(probedUrls, ["http://192.168.1.50:8080/health"]);
}

{
  // /health unreachable + /models unreachable -> unreachable (NOT ready!)
  const downRes = await probeProviderEndpointHealth(strataProfile, "secret-key", async () => {
    throw new Error("ECONNREFUSED");
  });
  assert.equal(downRes.state, "unreachable");
  assert.equal(downRes.reachable, false);
  assert.match(downRes.message, /192\.168\.1\.50:8080/);
}

{
  // /health 404 + /models 401 -> missing-secret
  const authRes = await probeProviderEndpointHealth(strataProfile, undefined, async (input) => {
    const url = String(input);
    if (url.endsWith("/health")) return new Response("not found", { status: 404 });
    return new Response("unauthorized", { status: 401 });
  });
  assert.equal(authRes.state, "missing-secret");
  assert.equal(authRes.reachable, false);
}

// 4. Loopback vs remote URL detection for API key warning
assert.equal(isLoopbackEndpointUrl("http://127.0.0.1:8080/v1"), true);
assert.equal(isLoopbackEndpointUrl("http://localhost:11434/v1"), true);
assert.equal(isLoopbackEndpointUrl("http://[::1]:1234/v1"), true);
assert.equal(isLoopbackEndpointUrl("http://192.168.1.50:8080/v1"), false);
assert.equal(isLoopbackEndpointUrl("http://100.64.10.20:8080/v1"), false);
assert.equal(isLoopbackEndpointUrl("https://api.openai.com/v1"), false);

console.error("Fase 1 fixes validation passed.");
