import type { ChangeEvent } from "react";

type Props = {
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
          <h1>Импорт, экспорт и обслуживание</h1>
          <p>Перенос библиотеки, резервные копии и инструменты обслуживания локальных данных.</p>
        </div>
        <div className="data-library-count"><strong>{libraryCount.toLocaleString("ru-RU")}</strong><span>тайтлов в библиотеке</span></div>
      </header>

      {error && <div className="error-message data-management-error" role="alert">{error}</div>}

      <div className="data-management-grid">
        <article className="data-management-card">
          <div className="data-card-icon">↓</div>
          <h2>Резервное копирование</h2>
          <p>Сохрани полную локальную библиотеку, личные записи, связи, записи сервисов и данные синхронизации в JSON.</p>
          <button className="primary-button" type="button" onClick={onExport} disabled={loading || !repositoryReady || backupExporting || busy}>
            {backupExporting ? "Подготавливаем копию..." : "Создать резервную копию"}
          </button>
          {backupExportStatus && <p className="data-action-status" role="status">{backupExportStatus}</p>}
        </article>

        <article className="data-management-card">
          <div className="data-card-icon">↻</div>
          <h2>Восстановление</h2>
          <p>Выбери JSON-файл резервной копии. Перед заменой приложение покажет изменения и повторно проверит актуальность библиотеки.</p>
          <label className={"secondary-button data-file-button" + (disabled ? " is-disabled" : "")}>
            {restoring ? "Восстанавливаем..." : "Выбрать резервную копию"}
            <input type="file" accept=".json,application/json" onChange={onRestoreFile} disabled={disabled} />
          </label>
          <small>Восстановление полностью заменяет локальную библиотеку. Без подтверждения оно не начнётся.</small>
        </article>

        <article className="data-management-card">
          <div className="data-card-icon">↑</div>
          <h2>Импорт данных</h2>
          <p>Импортируй собственный JSON-экспорт Mido или список MyAnimeList в XML. До применения можно проверить совпадения и ручные сопоставления.</p>
          <label className={"secondary-button data-file-button" + (disabled ? " is-disabled" : "")}>
            {importing ? "Импортируем..." : "Выбрать файл для импорта"}
            <input type="file" accept=".json,.xml,.xml.gz,.gz,application/json,text/xml,application/xml,application/gzip,application/x-gzip" onChange={onImportFile} disabled={disabled} />
          </label>
          <small>Максимальный размер файла: 25 МБ. Похожие названия не объединяются автоматически.</small>
        </article>

        <article className="data-management-card">
          <div className="data-card-icon">≡</div>
          <h2>Журнал синхронизации</h2>
          <p>История сеансов и операций хранится отдельно от пользовательской библиотеки. Её можно просмотреть и экспортировать.</p>
          <button className="secondary-button" type="button" onClick={onOpenHistory}>Открыть историю синхронизации</button>
        </article>
      </div>

      <section className="data-maintenance-section">
        <div>
          <div className="eyebrow">LOCAL MAINTENANCE</div>
          <h2>Обслуживание локальной библиотеки</h2>
          <p>Эти инструменты не меняют данные на MAL, AniList, Shikimori, AnimeGO, YummyAnime или Anixart.</p>
        </div>
        <article className="data-danger-card">
          <div>
            <strong>Удалить всю локальную библиотеку</strong>
            <p>Удалит локальные тайтлы, личные записи, исходные записи сервисов, связи, решения конфликтов и ожидающие удаления. История синхронизации и подключения аккаунтов сохранятся. Перед очисткой будет создана резервная копия.</p>
          </div>
          <button className="danger-button" type="button" onClick={onClearLibrary} disabled={loading || libraryCount === 0 || busy || deletingLibrary}>
            {deletingLibrary ? "Очищаем..." : "Очистить локальную библиотеку"}
          </button>
        </article>
      </section>
    </section>
  );
}
