import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { commitPluginInstall } from "../../src/plugins/plugin-install-transaction.js";
import type { PluginJsHost, PluginJsHostStartOptions } from "../../src/plugins/plugin-js-host.js";
import { OPENPETS_PLUGIN_MANIFEST_FILENAME } from "../../src/plugins/plugin-manifest.js";
import { PluginService } from "../../src/plugins/plugin-service.js";
import { PluginStateStore, type PluginStateRecord } from "../../src/plugins/plugin-state.js";
import { makePluginTestZip } from "./plugin-test-zip.js";

function findRepoRoot(): string {
  let current = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(current, "plugins", "community", "openpets.spotify-buddy", OPENPETS_PLUGIN_MANIFEST_FILENAME))) {
      return current;
    }
    const parent = resolve(current, "..");
    if (parent === current) break;
    current = parent;
  }
  throw new Error("Could not locate repository plugins directory.");
}

interface PackagedPluginFixture {
  readonly id: string;
  readonly version: string;
  readonly manifest: Record<string, unknown>;
  readonly zip: Buffer;
  readonly sha256: string;
  readonly downloadUrl: string;
}

function packagePluginFromDisk(pluginDir: string): PackagedPluginFixture {
  const manifestPath = join(pluginDir, OPENPETS_PLUGIN_MANIFEST_FILENAME);
  const manifestBuffer = readFileSync(manifestPath);
  const manifest = JSON.parse(manifestBuffer.toString("utf8")) as Record<string, unknown>;
  const id = String(manifest.id);
  const version = String(manifest.version);
  const entry = String(manifest.entry);

  const files: Array<{ name: string; data: Buffer }> = [
    { name: OPENPETS_PLUGIN_MANIFEST_FILENAME, data: manifestBuffer },
    { name: entry, data: readFileSync(join(pluginDir, entry)) },
  ];

  const assets = manifest.assets as { icons?: Record<string, string> } | undefined;
  if (assets?.icons) {
    for (const relPath of Object.values(assets.icons)) {
      files.push({ name: relPath, data: readFileSync(join(pluginDir, relPath)) });
    }
  }

  const localesDir = join(pluginDir, "locales");
  if (existsSync(localesDir)) {
    for (const localeFile of readdirSync(localesDir)) {
      if (!localeFile.endsWith(".json")) continue;
      files.push({
        name: `locales/${localeFile}`,
        data: readFileSync(join(localesDir, localeFile)),
      });
    }
  }

  const zip = makePluginTestZip(files);
  const sha256 = createHash("sha256").update(zip).digest("hex");
  const downloadUrl = `https://studio-api.openpets.dev/api/marketplace/plugins/${id}/releases/${version}/download`;
  return { id, version, manifest, zip, sha256, downloadUrl };
}

test("commitPluginInstall fsyncs staged files and state store cleanly on Windows without EPERM", async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), "chibi-plugin-fsync-"));
  try {
    const pluginsRoot = join(userDataPath, "plugins");
    mkdirSync(pluginsRoot, { recursive: true });
    const store = new PluginStateStore({ userDataPath });
    store.initialize();

    const id = "test.fsync-nested";
    const stagePath = join(pluginsRoot, `.tmp-${id}-stage`);
    const targetPath = join(pluginsRoot, id);
    mkdirSync(join(stagePath, "assets"), { recursive: true });
    mkdirSync(join(stagePath, "locales"), { recursive: true });
    writeFileSync(
      join(stagePath, OPENPETS_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        manifestVersion: 3,
        id,
        name: "Fsync Nested",
        version: "1.0.0",
        runtime: "javascript",
        sdkVersion: "4.0.0",
        minOpenPetsVersion: "5.0.0",
        entry: "index.js",
        permissions: [],
      }),
    );
    writeFileSync(join(stagePath, "index.js"), "export default {};\n");
    writeFileSync(join(stagePath, "assets", "icon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>\n");
    writeFileSync(join(stagePath, "locales", "en.json"), "{\"name\":\"Fsync Nested\"}\n");

    const record: PluginStateRecord = {
      id,
      version: "1.0.0",
      source: "catalog",
      installPath: targetPath,
      manifestPath: join(targetPath, OPENPETS_PLUGIN_MANIFEST_FILENAME),
      enabled: true,
      approvedPermissions: [],
      config: {},
    };

    // Exercises default syncFile (handle.sync) and syncState (file.sync) with no mock override.
    await commitPluginInstall({
      userDataPath,
      id,
      stagePath,
      store,
      activate: async () => {
        store.upsertRecord(record);
      },
    });

    assert.equal(store.getRecord(id)?.version, "1.0.0");
    assert.equal(existsSync(join(targetPath, "assets", "icon.svg")), true);
    assert.equal(existsSync(join(targetPath, "locales", "en.json")), true);
    assert.equal(readdirSync(pluginsRoot).some((name) => name.startsWith(".openpets-transaction-")), false);
  } finally {
    rmSync(userDataPath, { recursive: true, force: true });
  }
});

test("installCatalog installs real Spotify Buddy and System Resources packages end-to-end", async () => {
  const repoRoot = findRepoRoot();
  const spotify = packagePluginFromDisk(join(repoRoot, "plugins", "community", "openpets.spotify-buddy"));
  const sysResources = packagePluginFromDisk(join(repoRoot, "plugins", "official", "openpets.system-resources"));
  const fixtures = [spotify, sysResources];
  const zipByUrl = new Map(fixtures.map((item) => [item.downloadUrl, item.zip]));

  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    const parsed = new URL(url);
    const zip = zipByUrl.get(url);
    if (zip) {
      return new Response(new Uint8Array(zip));
    }
    if (parsed.pathname === "/api/marketplace/catalog.v2.json") {
      return Response.json({
        version: 2,
        generatedAt: "2026-12-17T12:00:00Z",
        plugins: fixtures.map((item) => ({
          id: item.id,
          name: item.id,
          version: item.version,
          description: `Catalog entry for ${item.id}`,
          runtime: item.manifest.runtime,
          sdkVersion: item.manifest.sdkVersion,
          minOpenPetsVersion: item.manifest.minOpenPetsVersion,
          permissions: item.manifest.permissions,
          ...(item.manifest.network ? { network: item.manifest.network } : {}),
          ...(item.manifest.auth ? { auth: item.manifest.auth } : {}),
          downloadUrl: item.downloadUrl,
          sha256: item.sha256,
          publisherType: item.id === sysResources.id ? "official" : "community",
        })),
      });
    }
    const detailMatch = parsed.pathname.match(/\/api\/marketplace\/plugins\/([^/]+)$/);
    if (detailMatch) {
      const pluginId = decodeURIComponent(detailMatch[1]);
      const item = fixtures.find((entry) => entry.id === pluginId);
      if (!item) return new Response("not found", { status: 404 });
      const publisherType = item.id === sysResources.id ? "official" : "community";
      const release = {
        id: `rel-${item.version}`,
        pluginId: item.id,
        version: item.version,
        status: "approved",
        runtime: item.manifest.runtime,
        sdkVersion: item.manifest.sdkVersion,
        minOpenPetsVersion: item.manifest.minOpenPetsVersion,
        permissions: item.manifest.permissions,
        ...(item.manifest.network ? { network: item.manifest.network } : {}),
        ...(item.manifest.auth ? { auth: item.manifest.auth } : {}),
        downloadUrl: item.downloadUrl,
        sha256: item.sha256,
      };
      return Response.json({
        ...release,
        id: item.id,
        releaseId: release.id,
        name: item.id,
        description: `Detail for ${item.id}`,
        category: "tools",
        tags: [],
        publisher: { id: publisherType, username: "openpets", displayName: "OpenPets", publisherType },
        iconUrl: null,
        heartCount: 0,
        ratingAverage: null,
        ratingCount: 0,
        downloadCount: 0,
        hearted: false,
        myRating: null,
        readme: "",
        screenshots: [],
        sourceUrl: null,
        homepageUrl: null,
        license: null,
        changelog: "",
        releases: [release],
      });
    }
    return new Response("not found", { status: 404 });
  };

  const userDataPath = mkdtempSync(join(tmpdir(), "chibi-plugin-install-e2e-"));
  const started: string[] = [];
  const jsHost: PluginJsHost = {
    async startPlugin(options: PluginJsHostStartOptions) {
      started.push(`${options.record.id}@${options.record.version}`);
      return { stop() {} };
    },
  };

  const service = new PluginService({
    userDataPath,
    petApi: { speak() {}, moveBy() {}, wander() {}, moveToHome() {} },
    currentAppVersion: "5.0.0",
    jsHost,
    fetchImpl,
    seedBundledPlugins: false,
    confirmPermissions: async () => true,
  });

  try {
    await service.start();

    const spotifyResult = await service.installCatalog(spotify.id);
    assert.equal(spotifyResult.ok, true, `Spotify Buddy install failed: ${spotifyResult.ok ? "" : spotifyResult.error}`);

    const sysResult = await service.installCatalog(sysResources.id);
    assert.equal(sysResult.ok, true, `System Resources install failed: ${sysResult.ok ? "" : sysResult.error}`);

    const spotifyRecord = service.stateStore.getRecord(spotify.id);
    const sysRecord = service.stateStore.getRecord(sysResources.id);
    assert.equal(spotifyRecord?.version, spotify.version);
    assert.equal(spotifyRecord?.enabled, true);
    assert.equal(spotifyRecord?.brokenReason, undefined);
    assert.equal(sysRecord?.version, sysResources.version);
    assert.equal(sysRecord?.enabled, true);
    assert.equal(sysRecord?.brokenReason, undefined);

    assert.equal(existsSync(join(userDataPath, "plugins", spotify.id, "assets", "spotify.svg")), true);
    assert.equal(existsSync(join(userDataPath, "plugins", sysResources.id, "assets", "cpu.svg")), true);
    assert.equal(existsSync(join(userDataPath, "plugins", sysResources.id, "locales", "es-419.json")), true);

    assert.equal(started.includes(`${spotify.id}@${spotify.version}`), true);
    assert.equal(started.includes(`${sysResources.id}@${sysResources.version}`), true);

    const pluginEntries = readdirSync(join(userDataPath, "plugins"));
    assert.equal(pluginEntries.some((name) => name.startsWith(".tmp-") || name.startsWith(".openpets-transaction-")), false);
  } finally {
    await service.stop();
    rmSync(userDataPath, { recursive: true, force: true });
  }
});
