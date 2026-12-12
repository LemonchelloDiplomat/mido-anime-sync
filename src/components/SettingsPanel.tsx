import type { AppLocale } from "../services/app-locale.js";

type Props = {
  locale: AppLocale;
  onLocaleChange: (locale: AppLocale) => void;
};

export function SettingsPanel({ locale, onLocaleChange }: Props) {
  return (
    <section className="preferences-page">
      <header>
        <div className="eyebrow">APPLICATION PREFERENCES</div>
        <h1>Настройки приложения</h1>
        <p>Пользовательские настройки Mido Anime Sync.</p>
      </header>
      <article className="preferences-card">
        <div>
          <h2>Язык интерфейса</h2>
          <p>Язык подписей, навигации и текстов приложения.</p>
        </div>
        <select aria-label="Язык интерфейса" value={locale} onChange={(event) => onLocaleChange(event.target.value as AppLocale)}>
          <option value="ru">Русский</option>
          <option value="en">English</option>
          <option value="ja">日本語</option>
        </select>
      </article>
      <div className="preferences-note">
        <strong>Остальные настройки</strong>
        <p>Дополнительные параметры внешнего вида и поведения будут добавляться по мере появления поддерживаемых настроек. Неактивные переключатели здесь не показываются.</p>
      </div>
    </section>
  );
}
