# План разработки Mido: каталог, библиотека и синхронизация

Дата: 2026-12-08  
Базовая ветка: `recovery/stable-working-baseline`

Цель: перейти от объединённого local-first списка к отдельному каталогу, личной библиотеке и provider account state, не потеряв существующие записи и не сломав рабочие интеграции.

## Принципы выполнения

- Одна небольшая законченная задача за раз.
- Не менять IndexedDB schema до backup/restore тестов и миграционного плана.
- Не удалять или сбрасывать данные для диагностики.
- Любой provider write сначала подтверждается API evidence и read-back.
- Не объединять записи только по fuzzy title.
- После каждого этапа: typecheck, целевые тесты, полный test suite при изменениях storage/sync, build.
- Коммитить только проверенные изменения. Не создавать дополнительные ветки без необходимости.

## Этап 1. Завершить duplicate matching и проверить regression suite

### 1.1 Локальная проверка текущего фикса
- [x] Подтянуть commit `edc991b`.
- [x] `npm run typecheck`.
- [x] `npx vitest run tests/matching.test.ts` (22/22).
- [ ] `npm test` (полный прогон после последнего коммита).
- [ ] `npm run build`.
- [ ] `npm run check:extension`.
- [ ] `npm run check:server`.

### 1.2 Duplicate quality gate

Текущий важный safety fix: совпадение внешнего ID одного сервиса больше не приводит к автоматическому слиянию, если обнаружено противоречие названий, года, формата, сезона или ID другого сервиса. Такие пары остаются в очереди как `manual_review`. Обычный exact-ID pair без известных противоречий может быть обработан существующим безопасным reconciliation при отсутствии competing pairs и provider-entry collisions.
- [x] Проверить exact external ID collisions, shared titles, fuzzy title, adjacent transpositions.
- [x] Добавить защиту exact-ID reconciliation от конфликтов названий, года, формата, сезона и других ID.
- [x] Проверить что synopsis/genres/studios являются только supporting evidence.
- [x] Добавить регрессионные сценарии разных сезонов и форматов; Kuroko's Basketball 2 / Kuroko no Basuke TV-2 остаются совместимыми при разном количестве эпизодов.
- [x] Подтвердить что общий scan получает всю библиотеку; Anixart-only режим использует тот же скан и фильтрует его результаты.
- [ ] Повторно прогнать полный regression suite после последних изменений.

**Готово, когда:** полный CI набор зелёный; нет автоматического merge без достаточного identity evidence; ручная проверка доступна для неоднозначных кандидатов.

## Этап 2. Спроектировать и закрепить разделение каталога и личной библиотеки

### 2.1 Domain contract
- [x] Зафиксировать архитектуру в `docs/CATALOG_LIBRARY_ARCHITECTURE.md`.
- [x] Добавить type contract `src/core/catalog-library-model.ts` без подключения к storage.
- [x] Утвердить правила canonical CatalogAnimeId и provider identity links (Mido-owned UUID; provider IDs остаются namespace aliases).
- [x] Утвердить multi-user ownership: persisted local profile ID now, authenticated cloud userId later.
- [x] Определить поля, которые относятся к catalog, user library, provider state; playback history остаётся отдельным последующим доменом.

- [x] Добавить storage-agnostic конструкторы и инварианты для CatalogAnimeRecord, UserLibraryEntry и ProviderLibraryEntry; покрыть unknown-field semantics тестами.

### 2.2 Свести capability model
- [x] Составить единый AdapterCapabilities v2 с per-field read/write/import/export в `src/core/adapter-capabilities-v2.ts` для всех шести сервисов.
- [x] Проверить call sites: legacy `streaming-tracker-registry` не имел runtime imports; удалить его, сохранив account lifecycle в `StreamingAccountManager`.
- [x] Добавить capability contract tests для шести провайдеров и backward-compatible sync projection. Runtime adapter/UI enforcement остаётся отдельной задачей.
- [x] Зафиксировать score scale, progress unit и favorite semantics по подтверждённой реализации; неподтверждённые поля объявлены unsupported.

**Готово, когда:** архитектурные границы подтверждены тестами типов/контрактов, все provider capabilities выводятся из одного реестра, документация совпадает с кодом.

## Этап 3. Подготовить безопасную миграцию старых данных

### Исправления по результатам smoke test восстановленной базы
- [x] Сделать название и постер тайтла в локальной библиотеке открывающими страницу деталей.
- [x] Показывать локальные и provider-метаданные на странице деталей даже без AniList ID; AniList используется как дополнительный источник, а не как обязательное условие.
- [x] Выводить provider average score на постере, если общий `averageScore` отсутствует; приводить исходную шкалу провайдера к шкале 0–10.
- [ ] Проверить клики, отображение карточек и оценки на восстановленной базе в локальном Tauri/WebView.
- [ ] Выполнить `npm test`, `npm run typecheck` и `npm run build` на локальной машине.

### 3.1 Инвентаризация и backup
- [x] Проверить IndexedDB schema/version в коде: база `midahoshi-anime-sync`, версия 10, 11 ожидаемых object stores.
- [x] Разделить Library snapshot V4 и полный backup всех object stores; документировать, что V4 не содержит служебные stores и sync journal.
- [x] Добавить read-only аудит/экспорт полного IndexedDB JSON backup: `dev-tools/indexeddb-audit.html`.
- [x] Отключить устаревший dev endpoint клонирования, рассчитанный на IndexedDB v7.
- [ ] Запустить аудит на том же origin, получить фактические counts и скачать полный snapshot.
- [x] Добавить dev-only Restore Verifier для полного backup v1: предварительная валидация схемы/ключей, восстановление в новую тестовую IndexedDB, сравнение схемы, индексов, количеств и JSON-содержимого всех stores.
- [x] Запустить Restore Verifier на пользовательском backup: восстановлено 4 920 записей в 11 stores; схема, индексы, количества и содержимое совпадают. Тестовая база: `midahoshi-anime-sync-restore-test-b758dc26-4530-4a36-a67e-5a2fb56f3d21`.
- [ ] Зафиксировать контрольные суммы/количества и sample records для каждого source.
- [x] Restore Verifier не открывает и не меняет исходную базу; тестовая база создаётся с уникальным префиксом и не удаляется автоматически.
- [x] Добавить dev-only запуск приложения на уже существующей restore-test базе; перед открытием проверять существование и версию 10, не создавать отсутствующую базу и не запускать миграции.
- [ ] Проверить загрузку библиотеки и чтение восстановленной копии через URL `?database=<точное-имя-restore-test-базы>`; не запускать синхронизацию и внешние операции.
- [ ] Не менять исходную базу до успешного restore теста.

### 3.2 Migration design

- [x] Добавить read-only preflight analyzer для legacy V4 model: counts, duplicate IDs, duplicate source keys, orphan references, provider external-ID collisions и строки без явного provider ID.
- [x] Preflight не создаёт новые IDs, не меняет входные данные и не пишет в IndexedDB; blocking issues останавливают переход к mapping.
- [ ] Проверить preflight на fixtures из реального backup (без публикации персональных записей).
- [ ] Зафиксировать mapping старый AnimeIdentity.id → новый CatalogAnimeId.
- [ ] Определить преобразование source=`local` в UserLibraryEntry.
- [ ] Преобразовать provider sourceEntries в ProviderLibraryEntry.
- [ ] Сохранить sourceMetadata, known flags, baselines, external IDs, identity relations, conflict resolutions, deletion intents и audit history.
- [ ] Добавить migration version, dry-run report и duplicate/orphan report.
- [ ] Определить mapping старый AnimeIdentity.id → новый CatalogAnimeId.
- [ ] Определить преобразование source=`local` в UserLibraryEntry.
- [ ] Преобразовать provider sourceEntries в ProviderLibraryEntry.
- [ ] Сохранить sourceMetadata, known flags, baselines, external IDs, identity relations, conflict resolutions, deletion intents и audit history.
- [ ] Добавить migration version, dry-run report и duplicate/orphan report.

### 3.3 Реализация
- [ ] Создать новую IndexedDB schema version с additive stores.
- [ ] Заполнять новые stores из старых, не удаляя старые stores на первом релизе.
- [ ] Выполнить post-migration invariants и сравнить totals.
- [ ] Поддержать повторный запуск/идемпотентность и восстановление из backup.
- [ ] Переключить чтение на новую модель за feature flag.
- [ ] Удалять legacy stores только после нескольких подтверждённых релизов и отдельного решения.

**Готово, когда:** migration passes fixture DBs and a copy of user's DB; counts/IDs/data are reconciled; rollback is demonstrated.

## Этап 4. Унифицировать импорт, экспорт и синхронизацию

**Progress update (2026-12-12):** shared six-provider import boundary is implemented on `feature/six-provider-sync-completion`. Streaming account imports and MAL/AniList/Shikimori sync snapshots now pass through the same provider identity resolver. YummyAnime status/favorite writes now have a fresh-snapshot diff, explicit preview/confirmation and read-back verification. Additional progress (2026-12-12): the import journal now persists blocked collision reports and resumes chunked imports after interruption. A shared export payload contract is wired into the catalog account sync and YummyAnime planner; AnimeGO retains its durable native write queue, while Anixart is explicitly read-only. MAL, AniList and Shikimori server requests are throttled with serialized provider rate limiters. Remaining work is end-to-end runtime verification on the user's Windows installation and final review of the complete six-provider stack. Regression hardening after CI exposed three YummyAnime edge cases: a complete watch-history snapshot now resets progress to zero when a title has no watched events; history pagination uses raw API row counts so malformed events cannot truncate later pages; and the client validates numeric anime/video IDs correctly. The local history route no longer clamps offsets at 10,000. These fixes have dedicated regression tests. CI is necessary but does not close Stage 4: live account read/write verification and Windows Tauri runtime checks remain open.

### 4.1 Единый import pipeline
`Fetch → Parse → Validate → Resolve identity → Preview → Apply`

- [x] Ввести ProviderImportAdapter contract с единым Fetch → Parse → Validate → Resolve потоком и AbortSignal.
- [x] Добавить canonical ProviderImportBatch: catalog candidates, provider entries, warnings, field coverage и provider provenance через исходные provider rows.
- [x] Неизвестные значения сохраняются с known-флагами; отсутствие данных не превращается в ноль/null/false.
- [x] Exact IDs auto-link; exact title + year + format применяется только при единственном безопасном совпадении; fuzzy остаётся только ручным.
- [x] Защитить duplicate provider IDs и конкурирующие claims на одну каталожную карточку; неоднозначные связи отправляются на manual review.
- [x] Добавить chunked partial import/resume через persistent provider import journal; повтор чанка идемпотентен после сбоя между записью и checkpoint.
- [x] Сохранять blocked identity-collision reports вместе с candidates/warnings; неоднозначный batch не применяется автоматически.
- [x] Подключить общий identity reconciliation к импортам AnimeGO/YummyAnime/Anixart и к remote snapshots MAL/AniList/Shikimori.

### 4.2 Единый export pipeline
`Select scope → Map capabilities → Build payload → Preview → Confirm → Write → Read-back`

- [x] Разделить backup export, provider export и metadata export; provider export не включает catalog metadata.
- [x] Ввести общий ProviderExportAdapter contract и capability-aware payload builder для всех шести сервисов.
- [x] Provider transports конвертируют status enum, score scale, dates и episode progress; YummyAnime использует явное пользовательское сопоставление статусов.
- [x] Remote delete выполняется только по явному deletion intent; Anixart остаётся read-only, пока нет подтверждённого write API.
- [x] Unsupported fields остаются локальными и явно перечисляются в export payload.

### 4.3 Unified sync engine
- [x] Единый field-level model: status, progress, score, favorite, shared metadata и provider-only metadata.
- [x] Baseline per local user + provider + catalog item через отдельные provider snapshots.
- [x] Three-way merge: local changed / remote changed / both changed; независимые поля применяются даже при конфликте другого поля.
- [x] Conflict resolution UI и diff/confirmation preview перед записью; неоднозначные identity links блокируют автоматический sync.
- [x] Provider-isolated durable queues для AnimeGO/YummyAnime; operation journal и recovery для MAL/AniList/Shikimori; read-only adapter для Anixart.
- [x] Retry/backoff, idempotent status/list writes, read-back verification и provider throttling; AniList ограничен консервативным режимом 28 запросов/минуту.
- [x] Baseline advances only after full successful reconciliation.
- [x] Provider list progress отделён от playback position и player progress.
- [x] YummyAnime: регрессия нулевого прогресса, raw-row pagination, большие offsets и числовые ID покрыты отдельными тестами.
- [ ] Запустить Windows Tauri runtime на реальном профиле и подтвердить загрузку/сохранение provider baselines без повреждения личной библиотеки.
- [ ] Для каждого подключённого сервиса выполнить read-only account refresh и сверить количество/поля с сайтом или официальным API.
- [ ] Для каждого поддерживаемого write-поля выполнить контролируемое изменение, повторное чтение и сверку persisted value; Anixart и unsupported-поля проверить как read-only.
- [ ] Проверить offline → online, отмену операции, повтор после сбоя и восстановление очереди/журнала на Windows runtime.

**Готово, когда:** все шесть сервисов проходят через общие import/export/sync contracts и capability registry, сохраняют собственные transports/parsers, а перечисленные Windows/live-account проверки завершены и задокументированы; неподдерживаемые операции не эмулируются.

## Этап 5. Довести Anixart до полноценной интеграции

### 5.1 Account read hardening
- [x] Mobile login and session validation.
- [x] Read all five list statuses with pagination.
- [x] Normalize status, personal vote and favorite.
- [ ] Fixture coverage for all observed response shapes and pagination edge cases.
- [ ] Verify session restore and API version compatibility.

### 5.2 Remote writes, only after evidence
- [ ] Inspect APK network strings/routes and app call sites for status/favorite/rating mutations.
- [ ] Capture requests/responses from a controlled account action where legally/technically permitted.
- [ ] Implement one operation at a time, beginning with status.
- [ ] Validate HTTP/API-level result and fetch list again to verify persisted state.
- [ ] Add rate limits, queue semantics and failure recovery.
- [ ] Repeat for rating and favorite only if supported by server API.

### 5.3 Playback and progress
- [ ] Map title → season → episode → source/player → voice/translation.
- [ ] Determine which source types are native Anixart playback and which are external intents.
- [ ] Inspect whether Anixart stores a watch event, last episode, playback position or only local player state.
- [ ] Keep player IDs, episode IDs and source IDs distinct.
- [ ] Implement read progress only if API semantics are stable and testable.
- [ ] Implement write progress only if the app itself sends a reproducible authenticated mutation and read-back confirms it.
- [ ] Do not infer watch progress from launching a player or opening an episode.

**Готово, когда:** every enabled capability has an evidence record, fixture tests, runtime write/read-back tests, and clear limitations for unsupported fields.

## Этап 6. Подготовить Linux Mint XFCE

### 6.1 Platform abstraction
- [ ] Replace Windows-only secure storage assumption with a platform-neutral SecretStore interface.
- [ ] Add Linux Secret Service/libsecret implementation; fail closed if unavailable.
- [ ] Keep Android Keystore and Windows Credential Manager adapters.
- [ ] Make runtime bootstrap select the correct platform adapter.
- [ ] Separate AnimeGO WebView2 authentication from shared account-manager contract.

### 6.2 Linux Tauri build
- [ ] Add Linux dependencies and CI build environment (GTK/WebKitGTK 4.1 and required development libraries).
- [ ] Add Linux bundle targets (.deb and AppImage if supported by packaging configuration).
- [ ] Verify Node sidecar/local server startup and shutdown.
- [ ] Check file paths, permissions, process signals, localhost networking, DNS and certificate handling.
- [ ] Verify IndexedDB persistence and backup/restore on Linux.
- [ ] Test Anixart native HTTP and Secret Service on Linux; keep AnimeGO explicitly unsupported until alternate auth exists.

### 6.3 Release quality
- [ ] Run npm test/typecheck/build and cargo check/build on Linux.
- [ ] Test clean install, update, uninstall and data preservation.
- [ ] Document Windows/Linux differences and backup transfer procedure.

**Готово, когда:** Linux Mint XFCE can run dev mode and a packaged build, securely restore accounts, import/export data and use supported providers without Windows-only dependencies.

## Definition of done for each implementation task

1. Code change is narrow and reviewed against the target architecture.
2. Unit/contract tests cover success, malformed payload, unknown fields, duplicates and provider failure.
3. Typecheck passes.
4. Relevant targeted tests pass.
5. Full tests/build pass for storage, sync, migration or platform changes.
6. Documentation/capability matrix updated in the same change.
7. Commit SHA and exact local commands recorded.
