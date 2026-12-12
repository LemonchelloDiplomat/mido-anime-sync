import {
  History,
  Home,
  RefreshCw,
  Compass,
  Database,
  LibraryBig,
  Plug,
  Settings,
  type LucideIcon,
} from "lucide-react";
import { translate, type AppLocale } from "../i18n.js";

export type AppPage = "home" | "library" | "catalog" | "sync" | "data" | "connections" | "history" | "settings";

type AppSidebarProps = {
  activePage: AppPage;
  locale: AppLocale;
  settingsLabel: string;
  onNavigate: (page: AppPage) => void;
};

const navigation: Array<{ id: AppPage; key: string; icon: LucideIcon }> = [
  { id: "home", key: "home", icon: Home },
  { id: "library", key: "library", icon: LibraryBig },
  { id: "catalog", key: "catalog", icon: Compass },
  { id: "sync", key: "sync", icon: RefreshCw },
  { id: "data", key: "data", icon: Database },
  { id: "connections", key: "connections", icon: Plug },
  { id: "history", key: "history", icon: History },
];

export function AppSidebar({ activePage, locale, settingsLabel, onNavigate }: AppSidebarProps) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-logo">M</div>
        <div className="brand-copy">
          <h2>Mido Anime Sync</h2>
          <span>{translate(locale, "common", "brandTagline")}</span>
        </div>
      </div>

      <div className="menu-label">{translate(locale, "common", "workspaceLabel")}</div>
      <nav className="navigation" aria-label={translate(locale, "common", "mainNavigation")}>
        {navigation.map(({ id, key, icon: Icon }) => {
          const label = translate(locale, "common", key);
          return (
            <button
              className={`nav-item ${activePage === id ? "active" : ""}`}
              key={id}
              type="button"
              aria-current={activePage === id ? "page" : undefined}
              aria-label={label}
              title={label}
              onClick={() => onNavigate(id)}
            >
              <Icon size={18} aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-bottom">
        <button
          className={`nav-item ${activePage === "settings" ? "active" : ""}`}
          type="button"
          aria-current={activePage === "settings" ? "page" : undefined}
          aria-label={settingsLabel}
          title={settingsLabel}
          onClick={() => onNavigate("settings")}
        >
          <Settings size={18} aria-hidden="true" />
          <span>{settingsLabel}</span>
        </button>
        <div className="version">mido-anime-sync v0.5</div>
      </div>
    </aside>
  );
}
