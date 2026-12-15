import { useState } from "react";
import type { ReactNode } from "react";
import { translate, type AppLocale } from "../i18n.js";
import { Palette, SlidersHorizontal, ShieldCheck, Languages, Database, Sparkles, PlayCircle, ArrowUp, ArrowDown } from "lucide-react";
import { getPlaybackFallbackEnabled, getPlaybackProviderOrder, getPlaybackProviderPreference, setPlaybackFallbackEnabled, setPlaybackProviderOrder, setPlaybackProviderPreference, type PlaybackProviderOrder, type PlaybackProviderPreference } from "../services/catalog-preferences.js";

type Props = {
  locale: AppLocale;
  onLocaleChange: (locale: AppLocale) => void;
};

type SettingsSection = "appearance" | "behavior" | "data" | "playback" | "language";

const sectionLabels: Record<AppLocale, Record<SettingsSection, string>> = {
  ru: { appearance: "Внешний вид", behavior: "Поведение", data: "Данные и безопасность", playback: "Просмотр", language: "Язык" },
  en: { appearance: "Appearance", behavior: "Behavior", data: "Data & security", playback: "Playback", language: "Language" },
  ja: { appearance: "外観", behavior: "動作", data: "データとセキュリティ", playback: "再生", language: "言語" },
};

const copy = {
  ru: {
    description: "Настройте оформление и поведение Mido Anime Sync.",
    appearanceDescription: "Оформление приложения и отображение библиотеки.",
    theme: "Тема приложения", themeHint: "Выбор светлой, тёмной или системной темы.",
    cards: "Карточки аниме", cardsHint: "Размер, плотность сетки и отображаемые сведения.",
    behaviorDescription: "Параметры запуска и поведения окна.",
    startup: "Запуск вместе с Windows", startupHint: "Автоматический запуск после входа в систему.",
    tray: "Сворачивать в системный трей", trayHint: "Оставлять приложение работающим в области уведомлений.",
    dataDescription: "Информация о локальном хранилище и безопасном обслуживании.",
    database: "Локальная база данных", path: "Расположение базы данных", pathHint: "Путь будет показан после подключения безопасного системного API.",
    cache: "Очистка кэша", cacheHint: "Будет очищать только временные файлы, не затрагивая библиотеку.",
    soon: "В разработке", playbackTitle: "Основной источник просмотра", playbackDescription: "Сервис, который Mido будет проверять первым при запуске серии.", playbackHint: "Если у основного источника нет серии или плеера, Mido попробует другие доступные сервисы.", animego: "AnimeGO", yummy: "YummyAnime", anixart: "Anixart (скоро)", fallback: "Автоматически проверять остальные источники", fallbackHint: "Если выбранный сервис не найдёт тайтл, серию или дорожку плеера, Mido перейдёт к следующему.", fallbackOrder: "Порядок резервного поиска", anixartUnavailable: "Плеер Anixart пока не подключён и будет пропущен.", language: "Язык приложения", languageHint: "Язык интерфейса и системных сообщений.",
    dark: "Тёмная", light: "Светлая", system: "Системная", compact: "Компактные", comfortable: "Стандартные", large: "Крупные",
  },
  en: {
    description: "Customize the appearance and behavior of Mido Anime Sync.",
    appearanceDescription: "App theme and library presentation.",
    theme: "App theme", themeHint: "Choose a light, dark, or system theme.",
    cards: "Anime cards", cardsHint: "Card size, grid density, and visible details.",
    behaviorDescription: "Startup and window behavior.",
    startup: "Launch with Windows", startupHint: "Start automatically after signing in.",
    tray: "Minimize to system tray", trayHint: "Keep the app running in the notification area.",
    dataDescription: "Local storage information and safe maintenance.",
    database: "Local database", path: "Database location", pathHint: "The path will appear when the secure system API is connected.",
    cache: "Clear cache", cacheHint: "Will remove temporary files only, never your library.",
    soon: "Coming soon", playbackTitle: "Preferred playback source", playbackDescription: "The service Mido checks first when you start an episode.", playbackHint: "If the preferred source has no episode or player, Mido tries other available services.", animego: "AnimeGO", yummy: "YummyAnime", anixart: "Anixart (coming soon)", fallback: "Automatically check other sources", fallbackHint: "If the selected service cannot find the title, episode, or player track, Mido tries the next source.", fallbackOrder: "Fallback source order", anixartUnavailable: "The Anixart player is not connected yet and will be skipped.", language: "Application language", languageHint: "Interface and system message language.",
    dark: "Dark", light: "Light", system: "System", compact: "Compact", comfortable: "Comfortable", large: "Large",
  },
  ja: {
    description: "Mido Anime Sync の外観と動作をカスタマイズします。",
    appearanceDescription: "アプリのテーマとライブラリの表示設定。",
    theme: "アプリのテーマ", themeHint: "ライト、ダーク、システムテーマを選択します。",
    cards: "アニメカード", cardsHint: "カードサイズ、グリッド密度、表示情報。",
    behaviorDescription: "起動とウィンドウの動作設定。",
    startup: "Windows と同時に起動", startupHint: "サインイン後に自動起動します。",
    tray: "システムトレイに最小化", trayHint: "通知領域でアプリを実行し続けます。",
    dataDescription: "ローカルストレージと安全なメンテナンス。",
    database: "ローカルデータベース", path: "データベースの場所", pathHint: "安全なシステム API 接続後にパスが表示されます。",
    cache: "キャッシュを消去", cacheHint: "ライブラリに触れず、一時ファイルのみを削除します。",
    soon: "開発中", playbackTitle: "優先再生ソース", playbackDescription: "エピソード再生時に最初に確認するサービス。", playbackHint: "エピソードやプレーヤーがない場合、別の利用可能なサービスを確認します。", animego: "AnimeGO", yummy: "YummyAnime", anixart: "Anixart (近日公開)", fallback: "他のソースを自動確認", fallbackHint: "選択したサービスでタイトル、エピソード、プレーヤーが見つからない場合、次のソースを確認します。", fallbackOrder: "代替ソースの順序", anixartUnavailable: "Anixart プレーヤーはまだ接続されていないためスキップされます。", language: "アプリの言語", languageHint: "インターフェースとシステムメッセージの言語。",
    dark: "ダーク", light: "ライト", system: "システム", compact: "コンパクト", comfortable: "標準", large: "大きい",
  },
} satisfies Record<AppLocale, Record<string, string>>;

function SettingGroup({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return <section className="preferences-group"><header><h2>{title}</h2>{description && <p>{description}</p>}</header><div className="preferences-group-content">{children}</div></section>;
}

function SettingRow({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return <div className="preferences-row"><div className="preferences-row-copy"><strong>{title}</strong>{description && <span>{description}</span>}</div>{children && <div className="preferences-row-control">{children}</div>}</div>;
}

export function SettingsPanel({ locale, onLocaleChange }: Props) {
  const [activeSection, setActiveSection] = useState<SettingsSection>("appearance");
  const [playbackProvider, setPlaybackProvider] = useState<PlaybackProviderPreference>(getPlaybackProviderPreference);
  const [fallbackEnabled, setFallbackEnabled] = useState(getPlaybackFallbackEnabled);
  const [providerOrder, setProviderOrder] = useState<PlaybackProviderOrder>(getPlaybackProviderOrder);
  const text = copy[locale];

  function moveProvider(source: PlaybackProviderPreference, direction: -1 | 1) {
    if (source === "anixart") return;
    const index = providerOrder.indexOf(source);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= providerOrder.length || providerOrder[target] === "anixart") return;
    const next = [...providerOrder];
    [next[index], next[target]] = [next[target]!, next[index]!];
    setProviderOrder(next);
    setPlaybackProviderOrder(next);
  }
  const nav = [
    { id: "appearance" as const, Icon: Palette },
    { id: "behavior" as const, Icon: SlidersHorizontal },
    { id: "data" as const, Icon: ShieldCheck },
    { id: "playback" as const, Icon: PlayCircle },
    { id: "language" as const, Icon: Languages },
  ];

  return (
    <section className="preferences-page">
      <header className="preferences-heading">
        <div>
          <div className="eyebrow">{translate(locale, "common", "applicationPreferences")}</div>
          <h1>{translate(locale, "common", "appSettings")}</h1>
          <p>{text.description}</p>
        </div>
      </header>

      <div className="preferences-layout">
        <nav className="preferences-sidebar" aria-label={translate(locale, "common", "appSettings")}>
          {nav.map(({ id, Icon }) => (
            <button key={id} type="button" className={`preferences-nav-item${activeSection === id ? " is-active" : ""}`} onClick={() => setActiveSection(id)} aria-current={activeSection === id ? "page" : undefined}>
              <Icon size={17} aria-hidden="true" />
              <span>{sectionLabels[locale][id]}</span>
            </button>
          ))}
        </nav>

        <div className="preferences-content">
          {activeSection === "appearance" && (
            <>
              <div className="preferences-section-heading"><Sparkles size={19} /><div><h2>{sectionLabels[locale].appearance}</h2><p>{text.appearanceDescription}</p></div></div>
              <SettingGroup title={text.theme} description={text.themeHint}>
                <SettingRow title={text.theme}>
                  <select value="dark" disabled aria-label={text.theme}><option>{text.dark}</option><option>{text.light}</option><option>{text.system}</option></select>
                  <span className="preferences-coming-soon">{text.soon}</span>
                </SettingRow>
              </SettingGroup>
              <SettingGroup title={text.cards} description={text.cardsHint}>
                <div className="preferences-card-preview"><span className="preferences-preview-poster" /><span className="preferences-preview-lines"><i /><i /><i /></span><span className="preferences-preview-tag" /></div>
                <SettingRow title={text.cards}><select disabled aria-label={text.cards}><option>{text.comfortable}</option><option>{text.compact}</option><option>{text.large}</option></select><span className="preferences-coming-soon">{text.soon}</span></SettingRow>
              </SettingGroup>
            </>
          )}

          {activeSection === "behavior" && (
            <>
              <div className="preferences-section-heading"><SlidersHorizontal size={19} /><div><h2>{sectionLabels[locale].behavior}</h2><p>{text.behaviorDescription}</p></div></div>
              <SettingGroup title={sectionLabels[locale].behavior}>
                <SettingRow title={text.startup} description={text.startupHint}><input type="checkbox" disabled aria-label={text.startup} /><span className="preferences-coming-soon">{text.soon}</span></SettingRow>
                <SettingRow title={text.tray} description={text.trayHint}><input type="checkbox" disabled aria-label={text.tray} /><span className="preferences-coming-soon">{text.soon}</span></SettingRow>
              </SettingGroup>
            </>
          )}

          {activeSection === "data" && (
            <>
              <div className="preferences-section-heading"><Database size={19} /><div><h2>{sectionLabels[locale].data}</h2><p>{text.dataDescription}</p></div></div>
              <SettingGroup title={text.database}>
                <SettingRow title={text.path} description={text.pathHint}><span className="preferences-coming-soon">{text.soon}</span></SettingRow>
              </SettingGroup>
              <SettingGroup title={text.cache}>
                <SettingRow title={text.cache} description={text.cacheHint}><button className="secondary-button" type="button" disabled>{text.soon}</button></SettingRow>
              </SettingGroup>
            </>
          )}

          {activeSection === "playback" && (
            <>
              <div className="preferences-section-heading"><PlayCircle size={19} /><div><h2>{text.playbackTitle}</h2><p>{text.playbackDescription}</p></div></div>
              <SettingGroup title={text.playbackTitle} description={text.playbackHint}>
                <SettingRow title={text.playbackTitle} description={text.playbackHint}>
                  <select aria-label={text.playbackTitle} value={playbackProvider} onChange={(event) => {
                    const value = event.target.value as PlaybackProviderPreference;
                    setPlaybackProvider(value);
                    setPlaybackProviderPreference(value);
                  }}>
                    <option value="animego">{text.animego}</option>
                    <option value="yummyanime">{text.yummy}</option>
                    <option value="anixart" disabled>{text.anixart}</option>
                  </select>
                </SettingRow>
                <SettingRow title={text.fallback} description={text.fallbackHint}>
                  <input type="checkbox" checked={fallbackEnabled} onChange={(event) => {
                    const enabled = event.target.checked;
                    setFallbackEnabled(enabled);
                    setPlaybackFallbackEnabled(enabled);
                  }} aria-label={text.fallback} />
                </SettingRow>
              </SettingGroup>
              <SettingGroup title={text.fallbackOrder} description={text.anixartUnavailable}>
                <ol className="mido-playback-order">
                  {providerOrder.map((source, index) => (
                    <li key={source}>
                      <span>{index + 1}. {source === "animego" ? text.animego : source === "yummyanime" ? text.yummy : text.anixart}</span>
                      <div>
                        <button type="button" aria-label={`Move ${source} up`} disabled={index === 0 || source === "anixart" || providerOrder[index - 1] === "anixart"} onClick={() => moveProvider(source, -1)}><ArrowUp size={15} /></button>
                        <button type="button" aria-label={`Move ${source} down`} disabled={index === providerOrder.length - 1 || source === "anixart" || providerOrder[index + 1] === "anixart"} onClick={() => moveProvider(source, 1)}><ArrowDown size={15} /></button>
                      </div>
                    </li>
                  ))}
                </ol>
              </SettingGroup>
            </>
          )}

          {activeSection === "language" && (
            <>
              <div className="preferences-section-heading"><Languages size={19} /><div><h2>{sectionLabels[locale].language}</h2><p>{text.languageHint}</p></div></div>
              <SettingGroup title={text.language} description={text.languageHint}>
                <SettingRow title={text.language}>
                  <select aria-label={text.language} value={locale} onChange={(event) => onLocaleChange(event.target.value as AppLocale)}>
                    <option value="ru">{translate(locale, "settings", "russian")}</option>
                    <option value="en">{translate(locale, "settings", "english")}</option>
                    <option value="ja">{translate(locale, "settings", "japanese")}</option>
                  </select>
                </SettingRow>
              </SettingGroup>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
