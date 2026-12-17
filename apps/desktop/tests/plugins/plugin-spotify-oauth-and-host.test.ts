import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { PluginWebContentsLike, PluginWindowLike } from "../../src/plugins/plugin-js-host.js";
import type { OpenPetsJavascriptPluginManifest } from "../../src/plugins/plugin-manifest.js";
import { defaultSpotifyOauthPort, PluginOauthBroker } from "../../src/plugins/plugin-oauth.js";
import { createDefaultPluginHostCapabilities } from "../../src/plugins/plugin-sdk-default-capabilities.js";
import { PluginSdkBridge } from "../../src/plugins/plugin-sdk-bridge.js";
import { PluginStateStore } from "../../src/plugins/plugin-state.js";
import type { PluginSecretsStore } from "../../src/state/plugin-secrets.js";

const electronMock = `data:text/javascript,${encodeURIComponent(`
  export const app = { getAppPath: () => process.cwd(), getPath: () => process.cwd() };
  export const BrowserWindow = class {};
  export const ipcMain = { handle: () => {}, removeHandler: () => {}, on: () => {}, off: () => {} };
  export const session = { fromPartition: () => ({}) };
  export default { app, BrowserWindow, ipcMain, session };
`)}`;

register(`data:text/javascript,${encodeURIComponent(`
  export async function resolve(specifier, context, nextResolve) {
    if (specifier === "electron") return { url: ${JSON.stringify(electronMock)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);

const {
  attachPluginWebContentsLifecycle,
  safeExecutePluginJs,
} = await import("../../src/plugins/plugin-js-host.js");

test("plugin-js-host lifecycle never throws Object has been destroyed when window/webContents tear down", async () => {
  const contentsEmitter = new EventEmitter();
  const sessionEmitter = new EventEmitter();
  let windowDestroyed = false;
  let contentsDestroyed = false;
  let execCalls = 0;

  const contents: PluginWebContentsLike = {
    isDestroyed: () => contentsDestroyed,
    executeJavaScript: async () => {
      if (contentsDestroyed) throw new TypeError("Object has been destroyed");
      execCalls += 1;
      return true;
    },
    on: (event, listener) => contentsEmitter.on(event, listener),
    once: (event, listener) => contentsEmitter.once(event, listener),
    removeListener: (event, listener) => contentsEmitter.removeListener(event, listener),
  };

  // Mirrors real Electron BrowserWindow destruction order: `window.isDestroyed()`
  // flips true and `window.webContents` getter throws BEFORE `"destroyed"` fires.
  const fakeWindow: PluginWindowLike = {
    isDestroyed: () => windowDestroyed,
    get webContents() {
      if (windowDestroyed) {
        throw new TypeError("Object has been destroyed");
      }
      return contents;
    },
    destroy() {
      windowDestroyed = true;
      contentsDestroyed = true;
      contentsEmitter.emit("destroyed");
    },
  };

  let cleanupCount = 0;
  const lifecycle = attachPluginWebContentsLifecycle({
    window: fakeWindow,
    session: {
      on: (event: string, listener: (...args: unknown[]) => void) => {
        sessionEmitter.on(event, listener);
        return sessionEmitter as never;
      },
      removeListener: (event: string, listener: (...args: unknown[]) => void) => {
        sessionEmitter.removeListener(event, listener);
        return sessionEmitter as never;
      },
    } as never,
    onConsoleMessage: () => undefined,
    onUnresponsive: () => undefined,
    onCleanup: () => {
      cleanupCount += 1;
    },
  });

  // 1. External destruction path: window/webContents already marked destroyed when "destroyed" fires.
  // Must NOT throw TypeError: Object has been destroyed and must remove session listeners.
  assert.doesNotThrow(() => fakeWindow.destroy());
  assert.equal(cleanupCount, 1);
  assert.equal(sessionEmitter.listenerCount("will-download"), 0);

  // 2. Subsequent stopAndDestroy() after window/contents already destroyed must remain safe.
  assert.doesNotThrow(() => lifecycle.stopAndDestroy());

  // 3. Late executeJavaScript calls on destroyed WebContents must resolve safely without throwing.
  const lateResult = await safeExecutePluginJs(contents, "1 + 1");
  assert.equal(lateResult, undefined);
  assert.equal(execCalls, 0);

  // 4. Normal stopAndDestroy() path removes all WebContents & session listeners before destroying window.
  const liveContentsEmitter = new EventEmitter();
  const liveSessionEmitter = new EventEmitter();
  let liveWindowDestroyed = false;
  let liveContentsDestroyed = false;
  const liveContents: PluginWebContentsLike = {
    isDestroyed: () => liveContentsDestroyed,
    executeJavaScript: async () => true,
    on: (event, listener) => liveContentsEmitter.on(event, listener),
    once: (event, listener) => liveContentsEmitter.once(event, listener),
    removeListener: (event, listener) => liveContentsEmitter.removeListener(event, listener),
  };
  const liveWindow: PluginWindowLike = {
    isDestroyed: () => liveWindowDestroyed,
    get webContents() {
      if (liveWindowDestroyed) throw new TypeError("Object has been destroyed");
      return liveContents;
    },
    destroy() {
      liveWindowDestroyed = true;
      liveContentsDestroyed = true;
      liveContentsEmitter.emit("destroyed");
    },
  };
  const liveLifecycle = attachPluginWebContentsLifecycle({
    window: liveWindow,
    session: {
      on: (event: string, listener: (...args: unknown[]) => void) => liveSessionEmitter.on(event, listener) as never,
      removeListener: (event: string, listener: (...args: unknown[]) => void) => liveSessionEmitter.removeListener(event, listener) as never,
    } as never,
    onConsoleMessage: () => undefined,
    onUnresponsive: () => undefined,
  });
  assert.doesNotThrow(() => liveLifecycle.stopAndDestroy());
  assert.equal(liveSessionEmitter.listenerCount("will-download"), 0);
  assert.equal(liveContentsEmitter.listenerCount("console-message"), 0);
  assert.equal(liveContentsEmitter.listenerCount("unresponsive"), 0);
  assert.equal(liveContentsEmitter.listenerCount("destroyed"), 0);
  assert.equal(liveWindowDestroyed, true);
});

test("Spotify Buddy OAuth login command completes end-to-end past the normal command timeout", async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), "chibi-spotify-oauth-e2e-"));
  const secretMap = new Map<string, string>();
  const secrets = {
    async get(pluginId: string, key: string) {
      return secretMap.get(`${pluginId}:${key}`);
    },
    async set(pluginId: string, key: string, value: string) {
      secretMap.set(`${pluginId}:${key}`, value);
    },
    async delete(pluginId: string, key: string) {
      secretMap.delete(`${pluginId}:${key}`);
    },
    async has(pluginId: string, key: string) {
      return secretMap.has(`${pluginId}:${key}`);
    },
  } as unknown as PluginSecretsStore;

  let capturedAuthUrl = "";
  let capturedTokenBody = "";

  const broker = new PluginOauthBroker(secrets, {
    openUrl: async (url) => {
      capturedAuthUrl = url;
      const parsed = new URL(url);
      const redirectUri = parsed.searchParams.get("redirect_uri")!;
      const state = parsed.searchParams.get("state")!;
      // Simulate user taking longer than the 80ms command timeout to click "Agree" in browser.
      setTimeout(() => {
        const callbackUrl = new URL(redirectUri);
        callbackUrl.searchParams.set("code", "spotify-auth-code-xyz");
        callbackUrl.searchParams.set("state", state);
        void fetch(callbackUrl.toString()).catch(() => undefined);
      }, 180);
    },
    fetchImpl: async (input, init) => {
      assert.equal(String(input), "https://accounts.spotify.com/api/token");
      capturedTokenBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          access_token: "spotify-access-token-123",
          refresh_token: "spotify-refresh-token-456",
          expires_in: 3600,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  try {
    const store = new PluginStateStore({ userDataPath });
    store.initialize();

    const spotifyScopes = [
      "user-read-playback-state",
      "user-modify-playback-state",
      "user-read-currently-playing",
    ];
    const manifest: OpenPetsJavascriptPluginManifest = {
      manifestVersion: 3,
      id: "openpets.spotify-buddy",
      name: "Spotify Buddy",
      description: "Spotify playback companion",
      version: "2.0.2",
      runtime: "javascript",
      sdkVersion: "4.0.0",
      minOpenPetsVersion: "5.0.0",
      entry: "index.js",
      permissions: ["auth", "commands", "pet:speak", "secrets", "status"],
      auth: { spotify: { scopes: spotifyScopes } },
    };

    const record = store.upsertRecord({
      id: manifest.id,
      version: manifest.version,
      source: "catalog",
      installPath: join(userDataPath, "plugins", manifest.id),
      manifestPath: join(userDataPath, "plugins", manifest.id, "openpets.plugin.json"),
      manifestVersion: 3,
      runtime: "javascript",
      sdkVersion: "4.0.0",
      enabled: true,
      approvedPermissions: manifest.permissions,
      approvedAuthScopes: spotifyScopes.map((scope) => `spotify:${scope}`),
      config: { spotifyClientId: "test-spotify-client-id" },
    });

    const spoken: string[] = [];
    const petApi = {
      speak(message: string) {
        spoken.push(message);
      },
      moveBy() {},
      wander() {},
      moveToHome() {},
    };
    const bridge = new PluginSdkBridge({
      stateStore: store,
      petApi,
      scheduler: {
        setTimeout: (fn, ms) => {
          const id = setTimeout(fn, ms);
          return { cancel: () => clearTimeout(id) };
        },
      },
      capabilities: {
        ...createDefaultPluginHostCapabilities(petApi),
        auth: {
          oauth: (pluginId, config) => broker.oauth(pluginId, config),
          refresh: (pluginId, provider, allowedScopes) => broker.refresh(pluginId, provider, allowedScopes),
          signOut: (pluginId, provider) => broker.signOut(pluginId, provider),
        },
      },
    });

    const sdk = bridge.createApi(record, manifest);

    // 1. Register a normal hanging command and confirm normal 80ms timeout still works.
    sdk.commands.register(
      { id: "hanging-non-oauth", title: "Hanging" },
      async () => new Promise(() => undefined),
    );
    await assert.rejects(
      () => bridge.executeCommand(manifest.id, "hanging-non-oauth", undefined, 80),
      /Plugin command timed out/,
    );

    // 2. Register Spotify Buddy's login command and run it with the same 80ms base timeout.
    sdk.commands.register(
      { id: "spotify-login", title: "Login to Spotify" },
      async () => {
        const tokens = await sdk.auth.oauth({
          provider: "spotify",
          clientId: "test-spotify-client-id",
          scopes: spotifyScopes,
        });
        assert.equal(tokens.accessToken, "spotify-access-token-123");
        assert.equal(tokens.refreshToken, "spotify-refresh-token-456");
        sdk.pet.speak("Successfully connected to Spotify!");
      },
    );

    await bridge.executeCommand(manifest.id, "spotify-login", undefined, 80);

    // Verify Spotify authorization URL, PKCE params, loopback redirect URI, token exchange, and persisted secret.
    const authParsed = new URL(capturedAuthUrl);
    assert.equal(authParsed.origin + authParsed.pathname, "https://accounts.spotify.com/authorize");
    assert.equal(authParsed.searchParams.get("client_id"), "test-spotify-client-id");
    assert.equal(authParsed.searchParams.get("code_challenge_method"), "S256");
    assert.ok(authParsed.searchParams.get("code_challenge"));
    const usedRedirectUri = authParsed.searchParams.get("redirect_uri") ?? "";
    assert.match(usedRedirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    // When port 8888 is free on the machine, Spotify OAuth uses the deterministic port 8888.
    const usedPort = Number(new URL(usedRedirectUri).port);
    assert.ok(usedPort === defaultSpotifyOauthPort || usedPort > 0);

    const tokenParams = new URLSearchParams(capturedTokenBody);
    assert.equal(tokenParams.get("grant_type"), "authorization_code");
    assert.equal(tokenParams.get("code"), "spotify-auth-code-xyz");
    assert.equal(tokenParams.get("redirect_uri"), usedRedirectUri);
    assert.ok(tokenParams.get("code_verifier"));

    const persisted = JSON.parse((await secrets.get(manifest.id, "oauth:spotify")) ?? "{}") as {
      accessToken?: string;
      refreshToken?: string;
    };
    assert.equal(persisted.accessToken, "spotify-access-token-123");
    assert.equal(persisted.refreshToken, "spotify-refresh-token-456");
    assert.deepEqual(spoken, ["Successfully connected to Spotify!"]);
  } finally {
    rmSync(userDataPath, { recursive: true, force: true });
  }
});
