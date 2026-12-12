import type { ChangeEvent } from "react";
import { translate, type AppLocale } from "../i18n.js";

type Props = {
  locale: AppLocale;
  libraryCount: number;
  loading: boolean;
  repositoryReady: boolean;
  backupExporting: boolean;
  backupExportStatus: string;
  error: string;
  importing: boolean;
  restoring: boolean;
  deletingLibrary: boolean;
  busy: boolean;
  onExport: () => void;
  onImportFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onRestoreFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onClearLibrary: () => void;
  onOpenHistory: () => void;
};

export function DataManagementPanel({
  locale,
  libraryCount,
  loading,
  repositoryReady,
  backupExporting,
  backupExportStatus,
  error,
  importing,
  restoring,
  deletingLibrary,
  busy,
  onExport,
  onImportFile,
  onRestoreFile,
  onClearLibrary,
  onOpenHistory,
}: Props) {
  const disabled = loading || !repositoryReady || busy || importing || restoring || backupExporting || deletingLibrary;
  return (
    <section className="data-management-page">
      <header className="data-management-heading">
        <div>
          <div className="eyebrow">DATA & MAINTENANCE</div>
          <h1>{translate(locale, "common", "dataHeading")}</h1>
          <p>{translate(locale, "common", "dataDescription")}</p>
        </div>
        <div className="data-library-count"><strong>{libraryCount.toLocaleString(locale === "ru" ? "ru-RU" : locale === "ja" ? "ja-JP" : "en-US")}</strong><span>{translate(locale, "common", "titleCount")}</span></div>
      </header>

      {error && <div className="error-message data-management-error" role="alert">{error}</div>}

      <div className="data-management-grid">
        <article className="data-management-card">
          <div className="data-card-icon">↓</div>
          <h2>{translate(locale, "common", "backup")}</h2>
          <p>{translate(locale, "common", "backupDescription")}</p>
          <button className="primary-button" type="button" onClick={onExport} disabled={loading || !repositoryReady || backupExporting || busy}>
            {backupExporting ? translate(locale, "common", "prepareBackup") : translate(locale, "common", "createBackup")}
          </button>
          {backupExportStatus && <p className="data-action-status" role="status">{backupExportStatus}</p>}
        </article>

        <article className="data-management-card">
          <div className="data-card-icon">↻</div>
          <h2>{translate(locale, "common", "restore")}</h2>
          <p>{translate(locale, "common", "restoreDescription")}</p>
          <label className={"secondary-button data-file-button" + (disabled ? " is-disabled" : "")}>
            {restoring ? translate(locale, "common", "restoring") : translate(locale, "common", "chooseBackup")}
            <input type="file" accept=".json,application/json" onChange={onRestoreFile} disabled={disabled} />
          </label>
          <small>{translate(locale, "common", "restoreWarning")}</small>
        </article>

        <article className="data-management-card">
          <div className="data-card-icon">↑</div>
          <h2>{translate(locale, "common", "importData")}</h2>
          <p>{translate(locale, "common", "importDescription")}</p>
          <label className={"secondary-button data-file-button" + (disabled ? " is-disabled" : "")}>
            {importing ? translate(locale, "common", "importing") : translate(locale, "common", "chooseImport")}
            <input type="file" accept=".json,.xml,.xml.gz,.gz,application/json,text/xml,application/xml,application/gzip,application/x-gzip" onChange={onImportFile} disabled={disabled} />
          </label>
          <small>{translate(locale, "common", "importWarning")}</small>
        </article>

        <article className="data-management-card">
          <div className="data-card-icon">≡</div>
          <h2>{translate(locale, "common", "syncJournal")}</h2>
          <p>{translate(locale, "common", "journalDescription")}</p>
          <button className="secondary-button" type="button" onClick={onOpenHistory}>{translate(locale, "common", "syncHistory")}</button>
        </article>
      </div>

      <section className="data-maintenance-section">
        <div>
          <div className="eyebrow">LOCAL MAINTENANCE</div>
          <h2>{translate(locale, "common", "localMaintenance")}</h2>
          <p>Эти инструменты не меняют данные на MAL, AniList, Shikimori, AnimeGO, YummyAnime или Anixart.</p>
        </div>
        <article className="data-danger-card">
          <div>
            <strong>{translate(locale, "common", "deleteLocalLibrary")}</strong>
            <p>Удалит локальные тайтлы, личные записи, исходные записи сервисов, связи, решения конфликтов и ожидающие удаления. История синхронизации и подключения аккаунтов сохранятся. Перед очисткой будет создана резервная копия.</p>
          </div>
          <button className="danger-button" type="button" onClick={onClearLibrary} disabled={loading || libraryCount === 0 || busy || deletingLibrary}>
            {deletingLibrary ? translate(locale, "common", "clearing") : translate(locale, "common", "clearLocalLibrary")}
          </button>
        </article>
      </section>
    </section>
  );
}
