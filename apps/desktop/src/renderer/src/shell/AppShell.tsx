import React from "react";
import { useI18n } from "../i18n.js";
import { IconArrowUpCircle, IconClipboardList, IconFlame, IconLayoutDashboard, IconMessageHeart, IconPaw, IconPuzzle, IconSettings, IconShieldCheck, IconShoppingBag, IconSparkles, IconTerminal2, IconUsers, IconWand } from "@tabler/icons-react";

/** Sidebar destinations. "get-pets" is renderer-only; the rest match host route targets. */
export type ShellRoute = "dashboard" | "pets" | "feed" | "get-pets" | "plugins" | "assistant" | "guardian" | "clipboard" | "ai-setup" | "integrations" | "teams" | "feedback" | "settings";

type NavItem = {
  readonly id: ShellRoute;
  readonly labelKey: string;
  readonly icon: React.ReactNode;
  readonly legacyOnly?: boolean;
};

const primaryNav: readonly NavItem[] = [
  { id: "dashboard", labelKey: "cc.nav.dashboard", icon: <IconLayoutDashboard /> },
  { id: "pets", labelKey: "cc.nav.companions", icon: <IconPaw /> },
  { id: "feed", labelKey: "cc.nav.feed", icon: <IconFlame />, legacyOnly: true },
  { id: "get-pets", labelKey: "cc.nav.getPets", icon: <IconShoppingBag /> },
  { id: "plugins", labelKey: "cc.nav.plugins", icon: <IconPuzzle /> },
  { id: "assistant", labelKey: "cc.nav.assistant", icon: <IconSparkles /> },
  { id: "guardian", labelKey: "cc.nav.guardian", icon: <IconShieldCheck /> },
  { id: "clipboard", labelKey: "cc.nav.clipboard", icon: <IconClipboardList /> },
];

const secondaryNav: readonly NavItem[] = [
  { id: "ai-setup", labelKey: "cc.nav.aiSetup", icon: <IconWand />, legacyOnly: true },
  { id: "integrations", labelKey: "cc.nav.agents", icon: <IconTerminal2 />, legacyOnly: true },
  { id: "teams", labelKey: "cc.nav.teams", icon: <IconUsers />, legacyOnly: true },
  { id: "feedback", labelKey: "cc.nav.feedback", icon: <IconMessageHeart /> },
  { id: "settings", labelKey: "cc.nav.settings", icon: <IconSettings /> },
];

/**
 * The Control Center window frame: a clean sidebar with Chibi Desk's core
 * destinations. Inherited OpenPets routes (Feed, Teams, top-level Agents / AI Setup)
 * remain intact behind `legacyFeaturesEnabled` for easy upstream syncing.
 */
export function AppShell({
  route,
  logoUrl,
  companionCount,
  whatsNewUnreadCount = 0,
  updateAvailableVersion,
  legacyFeaturesEnabled = false,
  onOpenUpdate,
  onNavigate,
  children,
}: {
  readonly route: ShellRoute;
  readonly logoUrl: string;
  readonly companionCount: number | null;
  readonly whatsNewUnreadCount?: number;
  readonly updateAvailableVersion?: string | null;
  readonly legacyFeaturesEnabled?: boolean;
  readonly onOpenUpdate?: () => void;
  readonly onNavigate: (route: ShellRoute) => void;
  readonly children: React.ReactNode;
}) {
  const { t } = useI18n();
  const visiblePrimaryNav = primaryNav.filter((item) => legacyFeaturesEnabled || !item.legacyOnly);
  const visibleSecondaryNav = secondaryNav.filter((item) => legacyFeaturesEnabled || !item.legacyOnly);
  const renderItem = (item: NavItem, quiet: boolean) => {
    const active = item.id === route;
    const showUnreadDot = item.id === "feed" && whatsNewUnreadCount > 0 && !active;
    return (
      <button
        key={item.id}
        type="button"
        className={`cc-nav-item ${active ? "active" : ""} ${quiet ? "quiet" : ""}`}
        aria-current={active ? "page" : undefined}
        onClick={() => onNavigate(item.id)}
      >
        <span className="cc-nav-icon">{item.icon}</span>
        <span className="cc-nav-label">{t(item.labelKey)}</span>
        {item.id === "pets" && companionCount !== null && <span className="cc-nav-count">{companionCount}</span>}
        {showUnreadDot && <span className="cc-nav-dot" aria-label={t("cc.whatsNew.unreadBadge")} />}
      </button>
    );
  };

  return (
    <div className="cc-shell">
      <aside className="cc-sidebar">
        <div className="cc-brand">
          <img src={logoUrl} alt="Chibi Desk" className="cc-brand-logo" />
          <div className="cc-brand-text">
            <strong>Chibi Desk</strong>
            <span>{t("cc.nav.subtitle")}</span>
          </div>
        </div>
        <nav className="cc-nav" aria-label={t("cc.nav.main")}>
          {visiblePrimaryNav.map((item) => renderItem(item, false))}
        </nav>
        <div className="cc-nav-divider" />
        <nav className="cc-nav" aria-label={t("cc.nav.more")}>
          {visibleSecondaryNav.map((item) => renderItem(item, true))}
        </nav>
        {updateAvailableVersion && onOpenUpdate && (
          <div className="cc-sidebar-footer">
            <button
              type="button"
              className="cc-update-pill"
              onClick={onOpenUpdate}
            >
              <span className="cc-update-pill-icon">
                <IconArrowUpCircle />
              </span>
              <span className="cc-update-pill-label">
                {t("cc.updates.sidebarPill", { version: updateAvailableVersion })}
              </span>
              <span className="cc-update-pill-dot" aria-hidden="true" />
            </button>
          </div>
        )}
      </aside>
      <main className="cc-main">{children}</main>
    </div>
  );
}
