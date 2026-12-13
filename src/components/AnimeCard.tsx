import { useEffect, useState, type ReactNode } from "react";
import { BookmarkPlus, Check, Eye, Pause, X } from "lucide-react";
import type { PosterLoadInfo } from "../hooks/usePosterAudit.js";
import "./AnimeCard.css";

export type AnimeCardStatus =
  | "watching"
  | "completed"
  | "planned"
  | "on-hold"
  | "dropped"
  | null;

export interface AnimeCardProgress {
  current: number;
  total: number;
}

export interface AnimeCardProps {
  posterUrl?: string | null | undefined;
  title: string;
  altTitle?: string | null | undefined;
  format: "TV" | "Movie";
  formatLabel?: string | undefined;
  year?: number | null | undefined;
  userStatus?: AnimeCardStatus | undefined;
  statusLabel?: string | null | undefined;
  userScore?: number | null | undefined;
  progress?: AnimeCardProgress | null | undefined;
  onClick?: (() => void) | undefined;
  actions?: ReactNode | undefined;
  posterSource?: string | null | undefined;
  priority?: boolean | undefined;
  onPosterLoad?: ((info: PosterLoadInfo) => void) | undefined;
}

const statusConfig = {
  watching: { label: "Смотрю", className: "watching", Icon: Eye },
  completed: { label: "Просмотрено", className: "completed", Icon: Check },
  planned: { label: "В планах", className: "planned", Icon: BookmarkPlus },
  "on-hold": { label: "Отложено", className: "on-hold", Icon: Pause },
  dropped: { label: "Брошено", className: "dropped", Icon: X },
} satisfies Record<Exclude<AnimeCardStatus, null>, {
  label: string;
  className: string;
  Icon: typeof Eye;
}>;

export function AnimeCard({
  posterUrl,
  title,
  altTitle,
  format,
  formatLabel,
  year,
  userStatus = null,
  statusLabel,
  userScore = null,
  progress = null,
  onClick,
  actions,
  posterSource,
  priority = false,
  onPosterLoad,
}: AnimeCardProps) {
  const [imageError, setImageError] = useState(false);

  useEffect(() => {
    setImageError(false);
  }, [posterUrl]);

  const status = userStatus ? statusConfig[userStatus] : null;
  const safeProgress =
    userStatus === "watching" &&
    progress !== null &&
    Number.isFinite(progress.current) &&
    Number.isFinite(progress.total) &&
    progress.total > 0
      ? progress
      : null;
  const progressPercent = safeProgress
    ? Math.min(100, Math.max(0, (safeProgress.current / safeProgress.total) * 100))
    : 0;
  const scoreLabel = userScore !== null && Number.isFinite(userScore) && userScore > 0
    ? userScore.toFixed(1)
    : null;
  const normalizedAltTitle = altTitle?.trim();
  const showAltTitle = Boolean(
    normalizedAltTitle &&
    normalizedAltTitle.toLocaleLowerCase() !== title.trim().toLocaleLowerCase()
  );
  const posterContent = (
    <>
      {posterUrl && !imageError ? (
        <img
          className="mido-anime-card__image"
          src={posterUrl}
          alt={title}
          width={300}
          height={400}
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : "auto"}
          decoding="async"
          onLoad={(event) => onPosterLoad?.({
            source: posterSource?.trim() || "Unknown",
            url: posterUrl,
            naturalWidth: event.currentTarget.naturalWidth,
            naturalHeight: event.currentTarget.naturalHeight,
          })}
          onError={() => setImageError(true)}
        />
      ) : (
        <span className="mido-anime-card__placeholder" aria-label="Постер отсутствует">
          <span className="mido-anime-card__placeholder-symbol" aria-hidden="true">✦</span>
          <span>Нет постера</span>
        </span>
      )}

      {scoreLabel !== null && (
        <span className="mido-anime-card__score" aria-label={`Моя оценка: ${scoreLabel} из 10`}>
          <span aria-hidden="true">★</span>
          {scoreLabel}
        </span>
      )}

      {status && (
        <span
          className={`mido-anime-card__status mido-anime-card__status--${status.className}`}
          title={statusLabel ?? status.label}
          aria-label={statusLabel ?? status.label}
        >
          <status.Icon size={14} strokeWidth={2.4} aria-hidden="true" />
        </span>
      )}

      {safeProgress && (
        <span
          className="mido-anime-card__progress"
          role="progressbar"
          aria-label={`Просмотрено ${safeProgress.current} из ${safeProgress.total}`}
          aria-valuemin={0}
          aria-valuemax={safeProgress.total}
          aria-valuenow={Math.min(safeProgress.total, Math.max(0, safeProgress.current))}
        >
          <span
            className="mido-anime-card__progress-fill"
            style={{ width: `${progressPercent}%` }}
          />
        </span>
      )}
    </>
  );

  const poster = onClick ? (
    <button
      type="button"
      className="mido-anime-card__poster mido-anime-card__poster--interactive"
      onClick={onClick}
      aria-label={`Открыть тайтл: ${title}`}
    >
      {posterContent}
    </button>
  ) : (
    <div className="mido-anime-card__poster">{posterContent}</div>
  );

  return (
    <article className="mido-anime-card">
      {poster}
      <div className="mido-anime-card__info">
        {onClick ? (
          <button type="button" className="mido-anime-card__title" onClick={onClick} title={title}>
            {title}
          </button>
        ) : (
          <h3 className="mido-anime-card__title" title={title}>{title}</h3>
        )}

        {showAltTitle && (
          <p className="mido-anime-card__alt-title" title={normalizedAltTitle}>
            {normalizedAltTitle}
          </p>
        )}

        <div className="mido-anime-card__metadata">
          <span>{formatLabel ?? (format === "TV" ? "Сериал" : "Фильм")}</span>
          {year != null && <><span aria-hidden="true">·</span><span>{year}</span></>}
        </div>

        {actions && <div className="mido-anime-card__actions">{actions}</div>}
      </div>
    </article>
  );
}

export default AnimeCard;
