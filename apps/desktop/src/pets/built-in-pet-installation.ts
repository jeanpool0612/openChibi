import { app } from "electron";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { validatePetPackageMetadata } from "@open-pets/pet-format/package";
import { enumerateMotionBallAssets, motionMaxClipBytes } from "@open-pets/pet-format/motion";
import { readBoundedRegularFile } from "@open-pets/pet-format/node/files";
import { builtInPet, builtInPetAssetDirectory, bundledOptionalPets } from "./built-in-pet.js";
import { debug } from "../shared/logger.js";
import { getInstalledPetDir } from "./pet-paths.js";
import { installPetFromFolderWithResult } from "./pet-installation.js";

let installation: Promise<void> | undefined;
let optionalInstallation: Promise<void> | undefined;

async function ensureBundledMotionPetInstalled(petId: string, assetDirectory: string): Promise<void> {
  const source = join(app.getAppPath(), "assets", assetDirectory);
  const bundled = await readFile(join(source, "pet.json"), "utf8");
  const pkg = validatePetPackageMetadata(JSON.parse(bundled) as unknown, petId);
  if (pkg.format !== "motion") throw new Error(`Bundled pet ${petId} must be a Motion package.`);
  // Installation rewrites the manifest from validated metadata.
  const expected = Buffer.from(`${JSON.stringify(pkg.metadata, null, 2)}\n`);
  const assets = [
    "thumbnail.webp",
    ...enumerateMotionBallAssets(pkg.metadata).map((ball) => ball.file),
    ...Object.values(pkg.metadata.clips).map((clip) => clip.file),
  ];
  const installed = getInstalledPetDir(petId);
  if (await matchesBuiltInPackage(installed, source, expected, assets)) return;
  debug("pet.install", "installing bundled pet", { petId, reason: "missing, changed, or damaged files" });
  const result = await installPetFromFolderWithResult(source, petId);
  if (result.petId !== petId) throw new Error(`Bundled pet id does not match: ${petId}.`);
}

/**
 * Install the bundled Motion Chibi pet into the pets directory when missing or
 * different from the bundle. Call after install recovery and before carriers
 * start.
 */
export function ensureBuiltInPetInstalled(): Promise<void> {
  if (installation) return installation;
  installation = ensureBundledMotionPetInstalled(builtInPet.id, builtInPetAssetDirectory).finally(() => {
    installation = undefined;
  });
  return installation;
}

/**
 * Install bundled optional pets (such as the original Hoodie Cat) without
 * blocking initial startup of the default built-in pet.
 */
export function ensureBundledOptionalPetsInstalled(): Promise<void> {
  if (optionalInstallation) return optionalInstallation;
  optionalInstallation = (async () => {
    for (const optionalPet of bundledOptionalPets) {
      await ensureBundledMotionPetInstalled(optionalPet.id, optionalPet.assetDirectory);
    }
  })().finally(() => {
    optionalInstallation = undefined;
  });
  return optionalInstallation;
}

const verifyConcurrency = 8;

async function assetBytesMatch(installedPath: string, sourcePath: string): Promise<boolean> {
  const [sourceInfo, installedInfo] = await Promise.all([lstat(sourcePath), lstat(installedPath)]);
  if (
    sourceInfo.isSymbolicLink()
    || !sourceInfo.isFile()
    || installedInfo.isSymbolicLink()
    || !installedInfo.isFile()
    || sourceInfo.size !== installedInfo.size
  ) {
    return false;
  }
  const [bundledBytes, installedBytes] = await Promise.all([
    readBoundedRegularFile(sourcePath, motionMaxClipBytes, "Bundled built-in artwork"),
    readBoundedRegularFile(installedPath, sourceInfo.size, "Installed built-in artwork"),
  ]);
  return installedBytes.equals(bundledBytes);
}

async function matchesBuiltInPackage(
  installed: string,
  source: string,
  expectedManifest: Buffer,
  assets: readonly string[],
): Promise<boolean> {
  try {
    if (!(await lstat(installed)).isDirectory() || !(await lstat(join(installed, "clips"))).isDirectory()) return false;
    const manifest = await readBoundedRegularFile(join(installed, "pet.json"), expectedManifest.length, "Installed built-in manifest");
    if (!manifest.equals(expectedManifest)) return false;
    for (let index = 0; index < assets.length; index += verifyConcurrency) {
      const batch = assets.slice(index, index + verifyConcurrency);
      const results = await Promise.all(
        batch.map((name) => assetBytesMatch(join(installed, name), join(source, name))),
      );
      if (results.some((matched) => !matched)) return false;
    }
    return true;
  } catch (reason: unknown) {
    debug("pet.install", "built-in artwork needs repair", {
      reason: reason instanceof Error ? reason.message : String(reason),
    });
    return false;
  }
}
