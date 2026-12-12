import { t, type AppLocale } from "../i18n.js";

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
          <h2>{t(locale, "language")}</h2>
          <p>{locale === "ru" ? "Язык подписей, навигации и текстов приложения." : locale === "ja" ? "アプリの表示言語を選択します。" : "Choose the language used by the application interface."}</p>
        </div>
        <select aria-label={t(locale, "language")} value={locale} onChange={(event) => onLocaleChange(event.target.value as AppLocale)}>
          <option value="ru">{t(locale, "russian")}</option>
          <option value="en">{t(locale, "english")}</option>
          <option value="ja">{t(locale, "japanese")}</option>
        </select>
      </article>
      <div className="preferences-note">
        <strong>Остальные настройки</strong>
        <p>Дополнительные параметры внешнего вида и поведения будут добавляться по мере появления поддерживаемых настроек. Неактивные переключатели здесь не показываются.</p>
      </div>
    </section>
  );
}
