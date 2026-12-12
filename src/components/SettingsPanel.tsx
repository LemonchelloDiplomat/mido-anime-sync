import { translate, type AppLocale } from "../i18n.js";

type Props = {
  locale: AppLocale;
  onLocaleChange: (locale: AppLocale) => void;
};

export function SettingsPanel({ locale, onLocaleChange }: Props) {
  return (
    <section className="preferences-page">
      <header>
        <div className="eyebrow">{translate(locale, "common", "applicationPreferences")}</div>
        <h1>{translate(locale, "common", "appSettings")}</h1>
        <p>{translate(locale, "common", "settingsDescription")}.</p>
      </header>
      <article className="preferences-card">
        <div>
          <h2>{translate(locale, "settings", "language")}</h2>
          <p>{translate(locale, "settings", "languageDescription")}</p>
        </div>
        <select aria-label={translate(locale, "settings", "language")} value={locale} onChange={(event) => onLocaleChange(event.target.value as AppLocale)}>
          <option value="ru">{translate(locale, "settings", "russian")}</option>
          <option value="en">{translate(locale, "settings", "english")}</option>
          <option value="ja">{translate(locale, "settings", "japanese")}</option>
        </select>
      </article>
      <div className="preferences-note">
        <strong>{translate(locale, "settings", "otherSettings")}</strong>
        <p>{translate(locale, "settings", "otherSettingsDescription")}</p>
      </div>
    </section>
  );
}
