import assert from "node:assert/strict";
import test from "node:test";

import { normalizeControlCenterRouteTarget } from "../../src/control-center/control-center-route.js";
import { installControlCenterFeedbackIpcHandlers } from "../../src/control-center/control-center-feedback-ipc.js";
import {
  CHIBI_GITHUB_ISSUES_URL,
  CHIBI_GITHUB_NEW_BUG_URL,
  CHIBI_GITHUB_NEW_IDEA_URL,
  CHIBI_GITHUB_REPO_URL,
  isOpenPetsLegacyFeaturesEnabled,
  resolveChibiIssuesUrl,
} from "../../src/shared/openpets-legacy-features.js";
import type { FeedbackClient } from "../../src/updates/feedback-client.js";

test("OpenPets legacy features flag defaults to false and enables only with explicit env var", () => {
  assert.equal(isOpenPetsLegacyFeaturesEnabled({}), false);
  assert.equal(isOpenPetsLegacyFeaturesEnabled({ CHIBI_ENABLE_OPENPETS_LEGACY_FEATURES: "0" }), false);
  assert.equal(isOpenPetsLegacyFeaturesEnabled({ CHIBI_ENABLE_OPENPETS_LEGACY_FEATURES: "true" }), false);
  assert.equal(isOpenPetsLegacyFeaturesEnabled({ CHIBI_ENABLE_OPENPETS_LEGACY_FEATURES: "1" }), true);
});

test("resolveChibiIssuesUrl strictly targets Chibi Desk GitHub repository", () => {
  assert.equal(resolveChibiIssuesUrl(), CHIBI_GITHUB_ISSUES_URL);
  assert.equal(resolveChibiIssuesUrl("issues"), CHIBI_GITHUB_ISSUES_URL);
  assert.equal(resolveChibiIssuesUrl("bug"), "https://github.com/login?return_to=/jeanpool0612/openChibi/issues/new");
  assert.equal(resolveChibiIssuesUrl("feature"), "https://github.com/login?return_to=/jeanpool0612/openChibi/issues/new");
  assert.equal(resolveChibiIssuesUrl("bug"), CHIBI_GITHUB_NEW_BUG_URL);
  assert.equal(resolveChibiIssuesUrl("feature"), CHIBI_GITHUB_NEW_IDEA_URL);
  assert.equal(resolveChibiIssuesUrl("repo"), CHIBI_GITHUB_REPO_URL);
});

test("settings route accepts advanced tab", () => {
  assert.deepEqual(
    normalizeControlCenterRouteTarget({ route: "settings", settingsTab: "advanced" }),
    { route: "settings", settingsTab: "advanced" },
  );
});

test("feedback IPC blocks all OpenPets server calls when legacyFeedbackEnabled is false", async () => {
  let networkCalls = 0;
  const failIfCalled = async () => {
    networkCalls += 1;
    throw new Error("OpenPets feedback client must not be called");
  };
  const client: FeedbackClient = {
    list: failIfCalled,
    findSimilar: failIfCalled,
    detail: failIfCalled,
    create: failIfCalled,
    edit: failIfCalled,
    remove: failIfCalled,
    vote: failIfCalled,
    addComment: failIfCalled,
    deleteComment: failIfCalled,
    report: failIfCalled,
  };
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
  installControlCenterFeedbackIpcHandlers({
    registerHandle: ((channel: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, handler);
    }) as never,
    client,
    getDeviceId: () => "test-device",
    getDisplayName: () => "",
    setDisplayName: () => undefined,
    collectDiagnostics: () => ({ appVersion: "0.2.1" }),
    legacyFeedbackEnabled: false,
    logger: { debug: () => undefined, warn: () => undefined },
  });

  const listResult = (await handlers.get("openpets:feedback-list")!({})) as { ok: boolean };
  const createResult = (await handlers.get("openpets:feedback-create")!({}, { category: "bug", title: "Test", body: "Test body text" })) as { ok: boolean };
  const similarResult = (await handlers.get("openpets:feedback-similar")!({}, "test", "bug")) as { ok: boolean; data: unknown[] };

  assert.equal(listResult.ok, false);
  assert.equal(createResult.ok, false);
  assert.equal(similarResult.ok, true);
  assert.deepEqual(similarResult.data, []);
  assert.equal(networkCalls, 0);
});
