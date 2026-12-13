import { useId, type ReactNode } from "react";

interface ServiceCardProps {
  logo: ReactNode;
  name: string;
  status: ReactNode;
  description: ReactNode;
  info?: ReactNode;
  actions: ReactNode;
  className?: string;
}

export function ServiceCard({
  logo,
  name,
  status,
  description,
  info,
  actions,
  className = "",
}: ServiceCardProps) {
  const infoId = useId();

  return (
    <article className={`service-card ${className}`}>
      <header className="service-card__header">
        <div className="service-card__identity">
          <div className="service-card__logo">{logo}</div>
          <h3 className="service-card__title">{name}</h3>
          {info && (
            <span className="service-card__info">
              <button
                className="service-card__info-trigger"
                type="button"
                aria-label={`More information about ${name}`}
                aria-describedby={infoId}
              >
                <span aria-hidden="true">i</span>
              </button>
              <span className="service-card__info-panel" id={infoId} role="tooltip">
                {info}
              </span>
            </span>
          )}
        </div>
        <div className="service-card__status">{status}</div>
      </header>
      {description ? <div className="service-card__description">{description}</div> : null}
      <div className="service-card__actions">{actions}</div>
    </article>
  );
}
