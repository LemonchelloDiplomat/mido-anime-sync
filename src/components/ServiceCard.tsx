import type { ReactNode } from "react";

interface ServiceCardProps {
  logo: ReactNode;
  name: string;
  status: ReactNode;
  description: ReactNode;
  actions: ReactNode;
  className?: string;
}

export function ServiceCard({
  logo,
  name,
  status,
  description,
  actions,
  className = "",
}: ServiceCardProps) {
  return (
    <article className={`service-card ${className}`}>
      <header className="service-card__header">
        <div className="service-card__identity">
          <div className="service-card__logo">{logo}</div>
          <h3 className="service-card__title">{name}</h3>
        </div>
        <div className="service-card__status">{status}</div>
      </header>
      <div className="service-card__description">{description}</div>
      <div className="service-card__actions">{actions}</div>
    </article>
  );
}
