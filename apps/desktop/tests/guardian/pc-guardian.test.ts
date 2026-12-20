import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_GUARDIAN_SETTINGS } from "../../src/guardian/guardian-contract.js";
import {
  getForbiddenPathReason,
  matchesWholeWordKeywords,
  suggestDuplicateKeep,
  validateOptionalSmbPath,
} from "../../src/guardian/guardian-safety.js";
import { PcGuardianService } from "../../src/guardian/guardian-service.js";
import type { PetAssistantTextModelRequest } from "../../src/assistant/pet-assistant-types.js";

const root = mkdtempSync(join(process.cwd(), ".guardian-test-"));

try {
  // 1. Default settings match user preferences
  assert.equal(DEFAULT_GUARDIAN_SETTINGS.trialMode, true);
  assert.equal(DEFAULT_GUARDIAN_SETTINGS.folders.downloads, true);
  assert.equal(DEFAULT_GUARDIAN_SETTINGS.folders.desktop, true);
  assert.equal(DEFAULT_GUARDIAN_SETTINGS.folders.documents, false);
  assert.equal(DEFAULT_GUARDIAN_SETTINGS.folders.pictures, false);
  assert.equal(DEFAULT_GUARDIAN_SETTINGS.folders.videos, false);
  assert.equal(DEFAULT_GUARDIAN_SETTINGS.unusedMonths, 6);
  assert.equal(DEFAULT_GUARDIAN_SETTINGS.quarantineRetentionDays, 30);
  assert.equal(DEFAULT_GUARDIAN_SETTINGS.smbQuarantinePath, "");
  assert.deepEqual(DEFAULT_GUARDIAN_SETTINGS.actionPolicies, {
    quarantine: "ask",
    disableStartup: "ask",
    emptyExpiredQuarantine: "ask",
    permanentDelete: "ask",
  });

  // 2. Whole-word exclusion keywords never match substrings
  const keywords = DEFAULT_GUARDIAN_SETTINGS.excludeKeywords;
  assert.equal(matchesWholeWordKeywords("C:\\Users\\usuario\\Desktop\\Uni\\tema1.pdf", keywords), "uni");
  assert.equal(matchesWholeWordKeywords("C:\\Users\\usuario\\Downloads\\mi-uni_2026\\apunte.docx", keywords), "uni");
  assert.equal(matchesWholeWordKeywords("C:\\Users\\usuario\\Downloads\\2-FP\\proyecto.pdf", keywords), "fp");
  assert.equal(matchesWholeWordKeywords("C:\\Users\\usuario\\Downloads\\Grado\\nota.txt", keywords), "grado");
  assert.equal(matchesWholeWordKeywords("C:\\Users\\usuario\\Downloads\\Unity\\demo.zip", keywords), null);
  assert.equal(matchesWholeWordKeywords("C:\\Users\\usuario\\Downloads\\community-pack.zip", keywords), null);
  assert.equal(matchesWholeWordKeywords("C:\\Users\\usuario\\Downloads\\reunion-amigos.mp4", keywords), null);
  assert.equal(matchesWholeWordKeywords("C:\\Users\\usuario\\Downloads\\60fps-video.mp4", keywords), null);
  assert.equal(matchesWholeWordKeywords("C:\\Users\\usuario\\Downloads\\degradado-azul.png", keywords), null);

  // 3. Forbidden system paths and SMB path validation
  assert.ok(getForbiddenPathReason("C:\\Windows\\System32\\cmd.exe"));
  assert.ok(getForbiddenPathReason("C:\\Program Files\\App\\app.exe"));
  assert.ok(getForbiddenPathReason("C:\\Program Files (x86)\\App\\app.exe"));
  assert.ok(getForbiddenPathReason("C:\\ProgramData\\file.dat"));
  assert.ok(getForbiddenPathReason("C:\\Users\\usuario\\AppData\\Local\\file.dat"));
  assert.equal(validateOptionalSmbPath(""), "");
  assert.equal(validateOptionalSmbPath("\\\\192.168.1.50\\cuarentena\\"), "\\\\192.168.1.50\\cuarentena");
  assert.throws(() => validateOptionalSmbPath("C:\\local\\not-smb"), /\\\\servidor\\recurso/);

  // 4. Duplicate keep suggestion prefers copy outside Downloads
  const suggestion = suggestDuplicateKeep(
    [
      { path: "C:\\Users\\usuario\\Downloads\\manual.pdf", name: "manual.pdf", sizeBytes: 100, mtimeMs: 200, atimeMs: 200, lastActivityMs: 200, extension: ".pdf" },
      { path: "C:\\Users\\usuario\\Desktop\\manual.pdf", name: "manual.pdf", sizeBytes: 100, mtimeMs: 100, atimeMs: 100, lastActivityMs: 100, extension: ".pdf" },
    ],
    "C:\\Users\\usuario\\Downloads",
  );
  assert.equal(suggestion.keepPath, "C:\\Users\\usuario\\Desktop\\manual.pdf");
  assert.match(suggestion.reason, /Descargas/);

  // 5. End-to-end service test with temp user folders
  const userDataPath = join(root, "userdata");
  const downloadsDir = join(root, "Downloads");
  const desktopDir = join(root, "Desktop");
  const documentsDir = join(root, "Documents");
  const picturesDir = join(root, "Pictures");
  const videosDir = join(root, "Videos");
  for (const dir of [userDataPath, downloadsDir, desktopDir, documentsDir, picturesDir, videosDir]) {
    mkdirSync(dir, { recursive: true });
  }

  // Create test files:
  // - Exact duplicate in Downloads & Desktop
  const dupDownloads = join(downloadsDir, "asset.bin");
  const dupDesktop = join(desktopDir, "asset.bin");
  writeFileSync(dupDownloads, "DUPLICATE-CONTENT-1234567890");
  writeFileSync(dupDesktop, "DUPLICATE-CONTENT-1234567890");

  // - Old unused file (8 months old mtime & atime)
  const oldUnused = join(downloadsDir, "viejo-instalador.exe");
  writeFileSync(oldUnused, "OLD-INSTALLER-PAYLOAD");
  const eightMonthsAgo = new Date(Date.now() - 250 * 24 * 60 * 60 * 1000);
  utimesSync(oldUnused, eightMonthsAgo, eightMonthsAgo);

  // - Active file with stale Windows atime (10 months ago) but recent mtime (1 day ago) -> MUST NOT be unused
  const staleAtimeFile = join(downloadsDir, "unity-demo.zip");
  writeFileSync(staleAtimeFile, "ACTIVE-UNITY-ASSET");
  const tenMonthsAgo = new Date(Date.now() - 310 * 24 * 60 * 60 * 1000);
  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  utimesSync(staleAtimeFile, tenMonthsAgo, oneDayAgo);

  // - Project folder with .git inside Desktop -> MUST be excluded completely
  const projectDir = join(desktopDir, "mi-repo");
  mkdirSync(join(projectDir, ".git"), { recursive: true });
  writeFileSync(join(projectDir, "viejo-codigo.ts"), "OLD-CODE");
  utimesSync(join(projectDir, "viejo-codigo.ts"), eightMonthsAgo, eightMonthsAgo);

  // - Class notes folder ("Uni") inside Downloads -> MUST be excluded completely
  const uniDir = join(downloadsDir, "Uni");
  mkdirSync(uniDir, { recursive: true });
  writeFileSync(join(uniDir, "examen-final.pdf"), "CLASS-PDF");
  utimesSync(join(uniDir, "examen-final.pdf"), eightMonthsAgo, eightMonthsAgo);

  // - File inside Documents (disabled by default) -> MUST NOT be scanned
  writeFileSync(join(documentsDir, "doc-oculto.txt"), "DOC-FILE");
  utimesSync(join(documentsDir, "doc-oculto.txt"), eightMonthsAgo, eightMonthsAgo);

  const trashedPaths: string[] = [];
  const explainedRequests: PetAssistantTextModelRequest[] = [];
  const notifications: string[] = [];

  const service = new PcGuardianService({
    userDataPath,
    folderPaths: {
      downloads: downloadsDir,
      desktop: desktopDir,
      documents: documentsDir,
      pictures: picturesDir,
      videos: videosDir,
      appDataPaths: [userDataPath],
    },
    trashItem: async (p) => {
      trashedPaths.push(p);
      rmSync(p, { force: true });
    },
    getTextModel: () => ({
      generate: async (request) => {
        explainedRequests.push(request);
        return { type: "text", text: "Es un instalador antiguo que puedes mover a cuarentena sin riesgo." };
      },
    }),
    onNotifyPet: (msg) => notifications.push(msg),
    scanStartupItems: async () => [],
    scanProcesses: async () => [],
  });

  // First scan in trial mode
  const report = await service.runScan("manual");
  assert.equal(report.trialMode, true);
  assert.equal(report.duplicates.length, 1);
  assert.equal(report.duplicates[0]?.suggestedKeepPath, dupDesktop);
  assert.equal(report.unusedFiles.some((f) => f.path === oldUnused), true);
  assert.equal(report.unusedFiles.some((f) => f.path === staleAtimeFile), false, "recent mtime prevents stale atime false positive");
  assert.equal(report.unusedFiles.some((f) => f.path.includes("mi-repo")), false, "git project must be excluded");
  assert.equal(report.unusedFiles.some((f) => f.path.includes("examen-final.pdf")), false, "class folder 'Uni' must be excluded");
  assert.equal(report.unusedFiles.some((f) => f.path.includes("doc-oculto.txt")), false, "Documents is disabled by default");

  // Trial mode blocks mutating actions
  await assert.rejects(() => service.quarantineFiles([oldUnused], "test"), /modo prueba/i);

  // Permanent delete can never be set to silent "auto"
  assert.throws(
    () => service.updateSettings({ actionPolicies: { permanentDelete: "auto" as never } }),
    /Automático silencioso/,
  );

  // Exit trial mode and test quarantine + SHA-256 verification + report pruning + 1-click restore
  service.updateSettings({ trialMode: false });
  const moved = await service.quarantineFiles([dupDownloads], "Duplicado confirmado");
  assert.equal(moved.movedCount, 1);
  assert.equal(existsSync(dupDownloads), false);
  assert.equal(moved.snapshot.lastReport?.duplicates.length, 0, "quarantined duplicate must be removed immediately from lastReport");
  const qItem = moved.snapshot.quarantineItems[0]!;
  assert.equal(existsSync(qItem.quarantinePath), true);

  // Restore brings file back to original location with exact content
  const restored = await service.restoreQuarantineItem(qItem.id);
  assert.equal(restored.restoredPath, dupDownloads);
  assert.equal(readFileSync(dupDownloads, "utf8"), "DUPLICATE-CONTENT-1234567890");
  assert.equal(existsSync(qItem.quarantinePath), false);

  // Even when quarantine mode is "auto-notify", duplicates are NEVER auto-quarantined — only non-duplicate unused files
  service.updateSettings({ actionPolicies: { quarantine: "auto-notify" } });
  await service.runScan("manual");
  assert.equal(existsSync(dupDownloads), true, "duplicates must NEVER be auto-quarantined");
  assert.equal(existsSync(dupDesktop), true, "duplicates must NEVER be auto-quarantined");
  assert.equal(existsSync(oldUnused), false, "non-duplicate unused file moved when user enabled auto-notify");
  assert.ok(notifications.length >= 1, "auto-notify emits user/pet notification");

  // Permanent delete requires explicit double confirmation
  const autoQuarantined = (await service.getSnapshot()).quarantineItems.find((i) => i.status === "quarantined")!;
  await assert.rejects(() => service.permanentlyDeleteQuarantineItem(autoQuarantined.id, false), /confirmación explícita/);
  const afterTrash = await service.trashQuarantineItem(autoQuarantined.id);
  assert.equal(trashedPaths.length, 1);
  assert.equal(afterTrash.quarantineItems.find((i) => i.id === autoQuarantined.id)?.status, "trashed");

  // Strata explanation sends ONLY compact metadata, never file contents
  const explain = await service.explainFinding({
    kind: "file",
    name: "viejo-instalador.exe",
    path: oldUnused,
    sizeBytes: 1024,
  });
  assert.match(explain.explanation, /cuarentena/);
  assert.equal(JSON.stringify(explainedRequests).includes("OLD-INSTALLER-PAYLOAD"), false);

  service.stop();
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log("pc-guardian tests passed.");
