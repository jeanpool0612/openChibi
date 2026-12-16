import assert from "node:assert/strict";

import { createPetIconCloudMarkup, resolvePetCloudIcon, type PetCloudIcon } from "../../src/pets/pet-icon-cloud.js";
import { PetAssistantFeedbackReducer, type PetAssistantFeedbackTarget } from "../../src/assistant/pet-assistant-feedback.js";

// 1. Reaction and status mapping to minimalist icon clouds
assert.equal(resolvePetCloudIcon(null, "thinking", false), "thinking");
assert.equal(resolvePetCloudIcon(null, "working", false), "thinking");
assert.equal(resolvePetCloudIcon(null, "waiting", false), "attention");
assert.equal(resolvePetCloudIcon(null, "success", false), "done");
assert.equal(resolvePetCloudIcon(null, "celebrating", false), "heart");
assert.equal(resolvePetCloudIcon(null, "waving", false), "heart");
assert.equal(resolvePetCloudIcon(null, "error", false), "error");
assert.equal(resolvePetCloudIcon({ message: "Hola" }, null, false), "attention");
assert.equal(resolvePetCloudIcon({ cloudIcon: "warning", message: "Duplicados" }, null, false), "warning");
assert.equal(resolvePetCloudIcon({ message: "Pausado" }, "thinking", true), null);

// 2. Cloud SVG markup renders without text body and carries open-chat trigger when requested
const allIcons: readonly PetCloudIcon[] = ["thinking", "attention", "warning", "done", "heart", "error"];
for (const icon of allIcons) {
  const html = createPetIconCloudMarkup(icon, { dismissToken: `tok-${icon}`, openChatOnClick: icon === "attention" });
  assert.ok(html.includes(`is-icon-cloud is-cloud-${icon}`), icon);
  assert.ok(html.includes('data-dismiss-token="tok-' + icon + '"'), icon);
  assert.ok(html.includes("<svg "), icon);
  assert.ok(!html.includes("bubble-text"), `${icon} should not render text body`);
  assert.equal(html.includes('data-bubble-open-chat="true"'), icon === "attention", icon);
}

// 3. PetAssistantFeedbackReducer routes closed-chat Assistant events to icon clouds
const calls: Array<{ kind: string; value?: unknown }> = [];
let chatExpanded = false;
const target: PetAssistantFeedbackTarget = {
  setActivity: (state) => calls.push({ kind: "activity", value: state }),
  showMessage: (message) => calls.push({ kind: "message", value: message }),
  showCloud: (icon, options) => calls.push({ kind: "cloud", value: { icon, ...options } }),
  clearCloud: () => calls.push({ kind: "clearCloud" }),
  performAction: (actionId) => calls.push({ kind: "action", value: actionId }),
  isChatExpanded: () => chatExpanded,
};

const reducer = new PetAssistantFeedbackReducer(target);
reducer.applyAssistantEvent({ type: "activity", sequence: 1, conversationId: "c1", turnId: "t1", activity: "thinking" });
assert.deepEqual(calls.at(-1), { kind: "cloud", value: { icon: "thinking", persistent: true } });

reducer.applyAssistantEvent({
  type: "terminal",
  sequence: 2,
  result: { conversationId: "c1", turnId: "t1", status: "completed", response: "Respuesta larga de Strata" },
});
assert.deepEqual(calls.at(-1), { kind: "cloud", value: { icon: "attention", openChatOnClick: true } });
assert.ok(!calls.some((call) => call.kind === "message"), "closed-chat reply should use cloud instead of desktop text bubble");

reducer.applyAssistantEvent({
  type: "terminal",
  sequence: 3,
  result: { conversationId: "c1", turnId: "t2", status: "failed", error: "timeout" },
});
assert.deepEqual(calls.at(-1), { kind: "cloud", value: { icon: "error", openChatOnClick: true } });

// When chat is expanded, no desktop cloud is shown
calls.length = 0;
chatExpanded = true;
reducer.applyAssistantEvent({ type: "activity", sequence: 4, conversationId: "c1", turnId: "t3", activity: "thinking" });
reducer.applyAssistantEvent({
  type: "terminal",
  sequence: 5,
  result: { conversationId: "c1", turnId: "t3", status: "completed", response: "Visible en el chat" },
});
assert.ok(!calls.some((call) => call.kind === "cloud"), "expanded chat should not show desktop cloud");

console.log("pet-icon-cloud tests passed");
