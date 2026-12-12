import { motion, useReducedMotion } from "framer-motion";
import { translate, type AppLocale } from "../i18n.js";
import {
  BookOpen,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Compass,
  History,
  PlayCircle,
  Plug,
  Search,
  Sparkles,
  Star,
} from "lucide-react";

export type DashboardAnime = {
  id: string;
  title: string;
  subtitle: string;
  posterUrl?: string | null;
  progress: number | null;
  episodes?: number | null;
};

type HomeDashboardProps = {
  locale: AppLocale;
  total: number;
  watching: number;
  completed: number;
  planned: number;
  favorites: number;
  loading: boolean;
  recentWatching: DashboardAnime[];
  onOpenLibrary: () => void;
  onOpenCatalog: () => void;
  onOpenConnections: () => void;
  onOpenHistory: () => void;
};

const statCards = [
  { key: "total", labelKey: "total", icon: BookOpen, tone: "violet" },
  { key: "watching", labelKey: "watching", icon: PlayCircle, tone: "blue" },
  { key: "completed", labelKey: "completed", icon: CheckCircle2, tone: "green" },
  { key: "planned", labelKey: "planned", icon: Clock3, tone: "amber" },
] as const;

export function HomeDashboard({
  locale,
  total,
  watching,
  completed,
  planned,
  favorites,
  loading,
  recentWatching,
  onOpenLibrary,
  onOpenCatalog,
  onOpenConnections,
  onOpenHistory,
}: HomeDashboardProps) {
  const reduceMotion = useReducedMotion();
  const values = { total, watching, completed, planned };
  const numberLocale = locale === "ru" ? "ru-RU" : locale === "ja" ? "ja-JP" : "en-US";

  return (
    <div className="home-dashboard">
      <motion.section
        className="home-hero"
        initial={reduceMotion ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28 }}
      >
        <div className="home-hero-copy">
          <span className="home-eyebrow"><Sparkles size={14} /> {translate(locale, "common", "homeEyebrow")}</span>
          <h1>{translate(locale, "common", "homeTitle")}</h1>
          <p>{translate(locale, "common", "homeDescription")}</p>
          <div className="home-hero-actions">
            <button className="home-primary-action" type="button" onClick={onOpenLibrary}>
              <BookOpen size={17} /> {translate(locale, "common", "openLibrary")}
            </button>
            <button className="home-secondary-action" type="button" onClick={onOpenCatalog}>
              <Search size={17} /> {translate(locale, "common", "findAnime")}
            </button>
          </div>
        </div>
        <div className="home-hero-art" aria-hidden="true">
          <div className="home-orbit home-orbit-one" />
          <div className="home-orbit home-orbit-two" />
          <div className="home-art-star">✦</div>
          <div className="home-art-caption">MIDO / YOUR ANIME SPACE</div>
        </div>
      </motion.section>

      <section className="home-section">
        <div className="home-section-heading">
          <div>
            <span className="home-eyebrow">{translate(locale, "common", "statsEyebrow")}</span>
            <h2>{translate(locale, "common", "libraryNumbers")}</h2>
          </div>
          <button type="button" className="home-text-action" onClick={onOpenLibrary}>
            {translate(locale, "common", "allLibrary")} <span aria-hidden="true">↗</span>
          </button>
        </div>
        <div className="home-stat-grid">
          {statCards.map(({ key, labelKey, icon: Icon, tone }, index) => (
            <motion.article
              className={`home-stat-card tone-${tone}`}
              key={key}
              initial={reduceMotion ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, delay: reduceMotion ? 0 : index * 0.045 }}
            >
              <div className="home-stat-icon"><Icon size={19} /></div>
              <strong>{loading ? "…" : values[key].toLocaleString(numberLocale)}</strong>
              <span>{translate(locale, "common", labelKey)}</span>
            </motion.article>
          ))}
        </div>
      </section>

      <div className="home-lower-grid">
        <section className="home-panel home-continue-panel">
          <div className="home-section-heading">
            <div>
              <span className="home-eyebrow">{translate(locale, "common", "continueEyebrow")}</span>
              <h2>{translate(locale, "common", "continueTitle")}</h2>
            </div>
            <button type="button" className="home-icon-action" onClick={onOpenLibrary} aria-label={translate(locale, "common", "openLibraryAria")}>
              <Compass size={18} />
            </button>
          </div>
          {recentWatching.length > 0 ? (
            <div className="home-watching-list">
              {recentWatching.map((anime) => (
                <button className="home-watching-item" key={anime.id} type="button" onClick={onOpenLibrary}>
                  <span className="home-watching-poster">
                    {anime.posterUrl ? <img src={anime.posterUrl} alt="" loading="lazy" /> : <Sparkles size={18} />}
                  </span>
                  <span className="home-watching-copy">
                    <strong>{anime.title}</strong>
                    <small>{anime.subtitle || translate(locale, "common", "watchingFallback")}</small>
                    <span className="home-progress-track">
                      <span style={{ width: anime.progress !== null && anime.episodes ? `${Math.min(100, Math.round(anime.progress / anime.episodes * 100))}%` : "0%" }} />
                    </span>
                  </span>
                  <span className="home-watching-progress">
                    {anime.progress === null ? "—" : anime.episodes ? `${anime.progress}/${anime.episodes}` : `${anime.progress} ${translate(locale, "common", "episodesShort")}`}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="home-empty-watching">
              <PlayCircle size={24} />
              <p>{loading ? translate(locale, "common", "emptyLoading") : translate(locale, "common", "emptyWatching")}</p>
              <button type="button" onClick={onOpenLibrary}>{translate(locale, "common", "openLibrary")}</button>
            </div>
          )}
        </section>

        <section className="home-panel home-quick-panel">
          <div className="home-section-heading">
            <div>
              <span className="home-eyebrow">{translate(locale, "common", "quickAccess")}</span>
              <h2>{translate(locale, "common", "whatNext")}</h2>
            </div>
            <Star size={18} className="home-quick-star" />
          </div>
          <button className="home-quick-link" type="button" onClick={onOpenCatalog}>
            <span className="home-quick-icon"><Search size={18} /></span>
            <span><strong>{translate(locale, "common", "findNewAnime")}</strong><small>{translate(locale, "common", "catalogServices")}</small></span>
            <span className="home-quick-arrow">↗</span>
          </button>
          <button className="home-quick-link" type="button" onClick={onOpenConnections}>
            <span className="home-quick-icon"><Plug size={18} /></span>
            <span><strong>{translate(locale, "common", "connectServices")}</strong><small>{translate(locale, "common", "otherTrackers")}</small></span>
            <span className="home-quick-arrow">↗</span>
          </button>
          <button className="home-quick-link" type="button" onClick={onOpenHistory}>
            <span className="home-quick-icon"><History size={18} /></span>
            <span><strong>{translate(locale, "common", "syncHistory")}</strong><small>{translate(locale, "common", "syncState")}</small></span>
            <span className="home-quick-arrow">↗</span>
          </button>
          <div className="home-favorite-note">
            <Star size={15} />
            <span><strong>{loading ? "…" : favorites}</strong> {translate(locale, "common", "favoriteCount")}</span>
          </div>
        </section>
      </div>
      <div className="home-footer-note"><CalendarDays size={14} /> {translate(locale, "common", "localLibraryNote")}</div>
    </div>
  );
}
