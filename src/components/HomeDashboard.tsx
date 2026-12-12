import { motion, useReducedMotion } from "framer-motion";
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
  { key: "total", label: "Всего в библиотеке", icon: BookOpen, tone: "violet" },
  { key: "watching", label: "Сейчас смотрю", icon: PlayCircle, tone: "blue" },
  { key: "completed", label: "Просмотрено", icon: CheckCircle2, tone: "green" },
  { key: "planned", label: "В планах", icon: Clock3, tone: "amber" },
] as const;

export function HomeDashboard({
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

  return (
    <div className="home-dashboard">
      <motion.section
        className="home-hero"
        initial={reduceMotion ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28 }}
      >
        <div className="home-hero-copy">
          <span className="home-eyebrow"><Sparkles size={14} /> ТВОЯ АНИМЕ-ВСЕЛЕННАЯ</span>
          <h1>Твоя коллекция. Твой ритм.</h1>
          <p>Следи за просмотром, собирай любимые истории и держи все списки в одном месте.</p>
          <div className="home-hero-actions">
            <button className="home-primary-action" type="button" onClick={onOpenLibrary}>
              <BookOpen size={17} /> Открыть библиотеку
            </button>
            <button className="home-secondary-action" type="button" onClick={onOpenCatalog}>
              <Search size={17} /> Найти аниме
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
            <span className="home-eyebrow">ТВОЯ СТАТИСТИКА</span>
            <h2>Библиотека в цифрах</h2>
          </div>
          <button type="button" className="home-text-action" onClick={onOpenLibrary}>
            Вся библиотека <span aria-hidden="true">↗</span>
          </button>
        </div>
        <div className="home-stat-grid">
          {statCards.map(({ key, label, icon: Icon, tone }, index) => (
            <motion.article
              className={`home-stat-card tone-${tone}`}
              key={key}
              initial={reduceMotion ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, delay: reduceMotion ? 0 : index * 0.045 }}
            >
              <div className="home-stat-icon"><Icon size={19} /></div>
              <strong>{loading ? "…" : values[key].toLocaleString("ru-RU")}</strong>
              <span>{label}</span>
            </motion.article>
          ))}
        </div>
      </section>

      <div className="home-lower-grid">
        <section className="home-panel home-continue-panel">
          <div className="home-section-heading">
            <div>
              <span className="home-eyebrow">НЕ ТЕРЯЙ НИТЬ</span>
              <h2>Продолжить просмотр</h2>
            </div>
            <button type="button" className="home-icon-action" onClick={onOpenLibrary} aria-label="Открыть библиотеку">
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
                    <small>{anime.subtitle || "Сейчас смотрю"}</small>
                    <span className="home-progress-track">
                      <span style={{ width: anime.progress !== null && anime.episodes ? `${Math.min(100, Math.round(anime.progress / anime.episodes * 100))}%` : "0%" }} />
                    </span>
                  </span>
                  <span className="home-watching-progress">
                    {anime.progress === null ? "—" : anime.episodes ? `${anime.progress}/${anime.episodes}` : `${anime.progress} эп.`}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="home-empty-watching">
              <PlayCircle size={24} />
              <p>{loading ? "Загружаем библиотеку…" : "Здесь появятся тайтлы, которые ты сейчас смотришь."}</p>
              <button type="button" onClick={onOpenLibrary}>Открыть библиотеку</button>
            </div>
          )}
        </section>

        <section className="home-panel home-quick-panel">
          <div className="home-section-heading">
            <div>
              <span className="home-eyebrow">БЫСТРЫЙ ДОСТУП</span>
              <h2>Что дальше?</h2>
            </div>
            <Star size={18} className="home-quick-star" />
          </div>
          <button className="home-quick-link" type="button" onClick={onOpenCatalog}>
            <span className="home-quick-icon"><Search size={18} /></span>
            <span><strong>Найти новое аниме</strong><small>Общий каталог и сервисы</small></span>
            <span className="home-quick-arrow">↗</span>
          </button>
          <button className="home-quick-link" type="button" onClick={onOpenConnections}>
            <span className="home-quick-icon"><Plug size={18} /></span>
            <span><strong>Подключить сервисы</strong><small>MAL, AniList, Shikimori и другие</small></span>
            <span className="home-quick-arrow">↗</span>
          </button>
          <button className="home-quick-link" type="button" onClick={onOpenHistory}>
            <span className="home-quick-icon"><History size={18} /></span>
            <span><strong>История синхронизации</strong><small>Состояние обмена данными</small></span>
            <span className="home-quick-arrow">↗</span>
          </button>
          <div className="home-favorite-note">
            <Star size={15} />
            <span><strong>{loading ? "…" : favorites}</strong> избранных тайтлов в твоей коллекции</span>
          </div>
        </section>
      </div>
      <div className="home-footer-note"><CalendarDays size={14} /> Локальная библиотека остаётся главным источником твоей коллекции.</div>
    </div>
  );
}
