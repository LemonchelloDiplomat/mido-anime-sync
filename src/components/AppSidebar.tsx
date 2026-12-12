import {
  History,
  Home,
  RefreshCw,
  Compass,
  LibraryBig,
  Plug,
  Settings,
  type LucideIcon,
} from "lucide-react";

export type AppPage = "home" | "library" | "catalog" | "sync" | "connections" | "history";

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

      <div className="menu-label">РАБОЧЕЕ ПРОСТРАНСТВО</div>
      <nav className="navigation" aria-label="Основная навигация">
        {navigation.map(({ id, label, icon: Icon }) => (
          <button
            className={`nav-item ${activePage === id ? "active" : ""}`}
            key={id}
            type="button"
            aria-current={activePage === id ? "page" : undefined}
            onClick={() => onNavigate(id)}
          >
            <Icon size={18} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      <div className="sidebar-bottom">
        <button
          className="nav-item"
          type="button"
          disabled
          aria-disabled="true"
          title="Настройки приложения будут добавлены на следующем этапе"
        >
          <Settings size={18} aria-hidden="true" />
          <span>{settingsLabel}</span>
        </button>
        <div className="version">mido-anime-sync v0.5</div>
      </div>
    </aside>
  );
}
