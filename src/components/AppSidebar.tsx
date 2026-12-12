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

export type AppPage = "home" | "library" | "catalog" | "sync" | "data" | "connections" | "history" | "settings";

type AppSidebarProps = {
  activePage: AppPage;
  settingsLabel: string;
  onNavigate: (page: AppPage) => void;
};

const navigation: Array<{ id: AppPage; label: string; icon: LucideIcon }> = [
  { id: "home", label: "Главная", icon: Home },
  { id: "library", label: "Моя библиотека", icon: LibraryBig },
  { id: "catalog", label: "Каталог", icon: Compass },
  { id: "sync", label: "Центр синхронизации", icon: RefreshCw },
  { id: "data", label: "Импорт и обслуживание", icon: Database },
  { id: "connections", label: "Подключения", icon: Plug },
  { id: "history", label: "История синхронизации", icon: History },
];

export function AppSidebar({
  activePage,
  settingsLabel,
  onNavigate,
}: AppSidebarProps) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-logo">M</div>
        <div className="brand-copy">
          <h2>Mido Anime Sync</h2>
          <span>ANIME SYNC</span>
        </div>
      </div>

      <div className="menu-label">{translate(locale, "common", "workspaceLabel")}</div>
      <nav className="navigation" aria-label={translate(locale, "common", "mainNavigation")}>
        {navigation.map(({ id, key, icon: Icon }) => {\n          const label = translate(locale, "common", key);\n          return (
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
        ))}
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
