/**
 * Feature flag governing inherited upstream OpenPets features that are hidden
 * by default in Chibi Desk (Teams, Community Feed, OpenPets Announcements,
 * and OpenPets Feedback backend).
 *
 * Upstream code is preserved in place so future upstream merges stay clean.
 * Set `CHIBI_ENABLE_OPENPETS_LEGACY_FEATURES=1` to re-enable them.
 */

export const CHIBI_GITHUB_REPO_URL = "https://github.com/jeanpool0612/openChibi";
export const CHIBI_GITHUB_ISSUES_URL = "https://github.com/jeanpool0612/openChibi/issues";
export const CHIBI_GITHUB_NEW_BUG_URL = "https://github.com/login?return_to=/jeanpool0612/openChibi/issues/new";
export const CHIBI_GITHUB_NEW_IDEA_URL = "https://github.com/login?return_to=/jeanpool0612/openChibi/issues/new";

export type ChibiIssuesLinkKind = "issues" | "bug" | "feature" | "repo";

export function resolveChibiIssuesUrl(kind: ChibiIssuesLinkKind = "issues"): string {
  if (kind === "bug") return CHIBI_GITHUB_NEW_BUG_URL;
  if (kind === "feature") return CHIBI_GITHUB_NEW_IDEA_URL;
  if (kind === "repo") return CHIBI_GITHUB_REPO_URL;
  return CHIBI_GITHUB_ISSUES_URL;
}

export function isOpenPetsLegacyFeaturesEnabled(
  env?: Readonly<Record<string, string | undefined>>,
): boolean {
  const source = env ?? (typeof process !== "undefined" ? process.env : undefined);
  return source?.CHIBI_ENABLE_OPENPETS_LEGACY_FEATURES === "1";
}
