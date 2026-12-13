import { useState } from "react";
import { translate, type AppLocale } from "../i18n.js";

export interface AnixartMetadataMigrationResult {
  scanned: number;
  eligible: number;
  updated: number;
  skipped: number;
  updatedFields: Record<string, number>;
  errors: Array<{ animeId: string; message: string }>;
}

interface Props {
  locale: AppLocale;
  onMigrate: () => Promise<AnixartMetadataMigrationResult>;
}

export function AnixartMetadataMigrationPanel({ locale, onMigrate }: Props) {
  const tr = (key: string) => translate(locale, "settings", key);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const fmt = (key: string, values: Record<string, string | number>) =>
    Object.entries(values).reduce(
      (text, [name, value]) => text.replaceAll(`{{${name}}}`, String(value)),
      tr(key),
    );

  async function migrate() {
    if (loading) return;

    setLoading(true);
    setMessage("");
    setError("");

    try {
      const result = await onMigrate();
      const fields = Object.entries(result.updatedFields)
        .map(([field, count]) => `${field}: ${count}`)
        .join(", ");

      setMessage(fmt("anixartMetadataMigrationSummary", {
        scanned: result.scanned,
        updated: result.updated,
        unchanged: result.scanned - result.updated,
        fields: fields ? fmt("fieldsFilled", { fields }) : "",
        errors: result.errors.length ? fmt("errorsCount", { count: result.errors.length }) : "",
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("anixartMetadataMigrationFailed"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="native-account-list-preview sync-provider-grid-wide anixart-metadata-migration">
      <h4>{tr("anixartMetadataTitle")}</h4>
      <p>{tr("anixartMetadataDescription")}</p>
      <button
        className="secondary-button"
        type="button"
        onClick={() => void migrate()}
        disabled={loading}
      >
        {loading ? tr("updatingMetadata") : tr("enrichExistingLibrary")}
      </button>
      {error && <p className="error-message" role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
