/**
 * The bundled Motion Chibi cat. It is installed from the app bundle into the
 * pets directory like any other pet, but it is protected: always present,
 * never removable, and the fallback whenever another pet is unavailable.
 */
export const builtInPet = {
  id: "chibi-cat-motion",
  displayName: "Chibi",
  builtIn: true,
  protected: true,
  installed: true,
} as const;

/** Bundled package folder, relative to the app's `assets` directory. */
export const builtInPetAssetDirectory = "chibi-cat";

/**
 * Optional bundled pets shipped alongside the default built-in pet so users can
 * switch to the original OpenPets companion at any time from Control Center.
 */
export const bundledOptionalPets = [
  {
    id: "hoodie-cat-motion",
    displayName: "Hoodie Cat",
    description: "A hoodie-wearing cat ready to greet, roam and play fetch.",
    assetDirectory: "built-in-pet",
  },
] as const;

/**
 * The id v4 and earlier used for the bundled Classic Hoodie Cat. Imported state
 * maps it to the Motion built-in, and local IPC still accepts it as an alias.
 * It stays reserved so no installed pet can claim it.
 */
export const legacyBuiltInPetId = "builtin";
