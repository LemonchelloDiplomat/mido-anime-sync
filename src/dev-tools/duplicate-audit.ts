import { auditLocalDuplicates, type DuplicateAuditResult } from "../core/duplicate-audit.js";
import type { AnimeIdentity, AnimeListEntry, AnimeSourceEntry } from "../core/types.js";

const DATABASE_NAME = "midahoshi-anime-sync";
const EXPECTED_VERSION = 10;
const runButton = document.querySelector<HTMLButtonElement>("#run")!;
const exportButton = document.querySelector<HTMLButtonElement>("#export")!;
const copyButton = document.querySelector<HTMLButtonElement>("#copy")!;
const filterInput = document.querySelector<HTMLInputElement>("#filter")!;
const statusNode = document.querySelector<HTMLDivElement>("#status")!;
const metricsNode = document.querySelector<HTMLDivElement>("#metrics")!;
const resultsNode = document.querySelector<HTMLElement>("#results")!;
const logsNode = document.querySelector<HTMLPreElement>("#logs")!;
const resultCountNode = document.querySelector<HTMLSpanElement>("#result-count")!;
let report: DuplicateAuditResult | null = null;

function log(message: string): void {
  const time = new Date().toLocaleTimeString();
  logsNode.textContent = (logsNode.textContent ? logsNode.textContent + "\n" : "") + `[${time}] ${message}`;
}
function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB read request failed."));
  });
}
async function openExistingDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") {
    throw new Error("Браузер не поддерживает безопасное перечисление IndexedDB. База не открыта.");
  }
  const databases = await indexedDB.databases();
  const existing = databases.find((database) => database.name === DATABASE_NAME);
  if (!existing) throw new Error(`База "${DATABASE_NAME}" не найдена на origin ${location.origin}. Открой окно из того же WebView/браузера, где запущено приложение.`);
  if (existing.version !== EXPECTED_VERSION) {
    throw new Error(`Найдена база версии ${existing.version}, ожидалась версия ${EXPECTED_VERSION}. Аудит остановлен без попытки миграции.`);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const request = indexedDB.open(DATABASE_NAME);
    request.onupgradeneeded = () => {
      try { request.transaction?.abort(); } catch { /* no-op */ }
      if (!settled) { settled = true; reject(new Error("IndexedDB запросил создание/обновление базы. Операция отменена для защиты исходных данных.")); }
    };
    request.onsuccess = () => {
      if (settled) { request.result.close(); return; }
      settled = true;
      resolve(request.result);
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      reject(request.error ?? new Error("Не удалось открыть IndexedDB."));
    };
    request.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new Error("Открытие базы заблокировано другой вкладкой. Закрой лишние окна Mido и повтори проверку."));
    };
  });
}
async function readLibrary(): Promise<{ anime: AnimeIdentity[]; sourceEntries: AnimeSourceEntry[]; legacyEntries: AnimeListEntry[]; version: number }> {
  const db = await openExistingDatabase();
  try {
    const required = ["anime", "sourceEntries"];
    const missing = required.filter((name) => !db.objectStoreNames.contains(name));
    if (missing.length) throw new Error("В базе отсутствуют обязательные хранилища: " + missing.join(", "));
    const stores = ["anime", "sourceEntries"];
    if (db.objectStoreNames.contains("entries")) stores.push("entries");
    const transaction = db.transaction(stores, "readonly");
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Ошибка readonly-транзакции."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Readonly-транзакция отменена."));
    });
    const [anime, sourceEntries, legacyEntries] = await Promise.all([
      requestValue(transaction.objectStore("anime").getAll() as IDBRequest<AnimeIdentity[]>),
      requestValue(transaction.objectStore("sourceEntries").getAll() as IDBRequest<AnimeSourceEntry[]>),
      stores.includes("entries")
        ? requestValue(transaction.objectStore("entries").getAll() as IDBRequest<AnimeListEntry[]>)
        : Promise.resolve([] as AnimeListEntry[]),
    ]);
    await done;
    return { anime, sourceEntries, legacyEntries, version: db.version };
  } finally { db.close(); }
}
function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}
function serviceName(value: string): string {
  const labels: Record<string, string> = { myanimelist: "MAL", anilist: "AniList", shikimori: "Shikimori", animego: "AnimeGO", yummyanime: "YummyAnime", anixart: "Anixart", local: "Локально" };
  return labels[value] ?? value;
}
function renderMetrics(value: DuplicateAuditResult): void {
  const cards: Array<[string, number]> = [
    ["Карточек в библиотеке", value.animeCount], ["Групп-кандидатов", value.groups.length],
    ["Пар с одинаковыми названиями", value.exactTitlePairs], ["Пар с одинаковыми внешними ID", value.externalIdPairs],
    ["Карточек внутри групп", value.recordsInGroups], ["Осиротевших source entries", value.orphanSourceEntries],
  ];
  metricsNode.innerHTML = cards.map(([label, count]) => `<div class="metric"><strong>${escapeHtml(count)}</strong><span>${escapeHtml(label)}</span></div>`).join("");
}
function recordSearchText(record: DuplicateAuditResult["records"][number]): string {
  return [record.id, record.title, ...record.titles, ...Object.entries(record.externalIds).flatMap(([service, id]) => [service, id]), ...record.sourceEntries.map((entry) => entry.source)].join(" ").toLocaleLowerCase();
}
function renderResults(): void {
  if (!report) return;
  const query = filterInput.value.trim().toLocaleLowerCase();
  const recordsById = new Map(report.records.map((record) => [record.id, record]));
  const groups = report.groups.filter((group) => {
    if (!query) return true;
    const groupText = group.animeIds.map((id) => recordsById.get(id)).filter((item): item is NonNullable<typeof item> => Boolean(item)).map(recordSearchText).join(" ");
    return groupText.includes(query) || group.sharedTitles.some((title) => title.includes(query));
  });
  resultCountNode.textContent = `Показано ${groups.length} из ${report.groups.length} групп`;
  if (!groups.length) { resultsNode.innerHTML = '<div class="empty">Совпадений по этому фильтру нет.</div>'; return; }
  resultsNode.innerHTML = groups.map((group, index) => {
    const type = group.classification === "title-and-id" ? "Совпадают название и внешний ID" : group.classification === "exact-title" ? "Совпадает нормализованное название" : "Совпадает внешний ID";
    const recordsHtml = group.animeIds.map((id) => {
      const record = recordsById.get(id);
      if (!record) return "";
      const ids = Object.entries(record.externalIds).filter(([, value]) => Boolean(value)).map(([service, value]) => `<span class="pill">${escapeHtml(serviceName(service))}: ${escapeHtml(value)}</span>`).join(" ");
      const entries = record.sourceEntries.map((entry) => `<span class="pill">${escapeHtml(serviceName(entry.source))}: ${escapeHtml(entry.status)} · прогресс ${escapeHtml(entry.progress)} · оценка ${escapeHtml(entry.score ?? "нет")}</span>`).join(" ");
      return `<div class="record"><strong>${escapeHtml(record.title)}</strong>
        <div class="muted">ID: <code>${escapeHtml(record.id)}</code></div>
        <div class="muted">Год: ${escapeHtml(record.year ?? "не указан")} · Формат: ${escapeHtml(record.format ?? "не указан")} · Серий: ${escapeHtml(record.episodes ?? "не указано")}</div>
        <div class="muted">Другие названия: ${escapeHtml(record.titles.join(" / ") || "нет")}</div>
        <div class="ids">${ids || '<span class="muted">Внешних ID нет</span>'}</div>
        <div class="ids">${entries || '<span class="muted">Source entries нет</span>'}</div></div>`;
    }).join("");
    const pairHtml = group.pairs.map((pair) => {
      const first = recordsById.get(pair.firstId), second = recordsById.get(pair.secondId);
      const conflicts = pair.conflicts.length ? `<div class="conflict">Проверить: ${escapeHtml(pair.conflicts.join("; "))}</div>` : '<div class="good muted">Известных противоречий по году/формату/сезону не найдено. Это всё ещё не команда на слияние.</div>';
      const matchedIds = pair.sharedExternalIds.map((item) => `${serviceName(item.service)}: ${item.id}`).join(", ");
      return `<div class="pair"><div><strong>${escapeHtml(first?.title ?? pair.firstId)}</strong> <span class="muted">↔</span> <strong>${escapeHtml(second?.title ?? pair.secondId)}</strong></div>
        <div class="muted">Совпавшие названия: ${escapeHtml(pair.sharedTitles.join(" | ") || "нет")}</div>
        <div class="muted">Общие ID: ${escapeHtml(matchedIds || "нет")}</div>${conflicts}</div>`;
    }).join("");
    return `<section class="group"><div class="group-head"><strong>Группа ${index + 1}: ${group.animeIds.length} карточки</strong><span class="pill">${escapeHtml(type)}</span></div>
      <div class="muted">Совпавшие названия: ${escapeHtml(group.sharedTitles.join(" · ") || "нет")}</div>
      <div class="records">${recordsHtml}</div><details><summary>Подробное сравнение пар (${group.pairs.length})</summary>${pairHtml}</details></section>`;
  }).join("");
}
async function runAudit(): Promise<void> {
  runButton.disabled = true; exportButton.disabled = true; copyButton.disabled = true; filterInput.disabled = true;
  report = null; metricsNode.innerHTML = ""; resultsNode.innerHTML = ""; logsNode.textContent = "";
  statusNode.textContent = "Подключаюсь к локальной базе в режиме только чтения...";
  log("Начало проверки. Сетевые запросы отключены.");
  const started = performance.now();
  try {
    const library = await readLibrary();
    const readMs = Math.round(performance.now() - started);
    log(`IndexedDB открыта: ${DATABASE_NAME}, schema v${library.version}; чтение заняло ${readMs} мс.`);
    log(`Прочитано записей: anime=${library.anime.length}, sourceEntries=${library.sourceEntries.length}, entries=${library.legacyEntries.length}.`);
    statusNode.textContent = "Сравниваю все варианты названий и внешние ID...";
    const analysisStarted = performance.now();
    report = auditLocalDuplicates({ ...library, databaseName: DATABASE_NAME, databaseVersion: library.version });
    const totalMs = Math.round(performance.now() - started);
    report.logs.push({ time: new Date().toISOString(), level: "info", message: `Полное время: ${totalMs} мс. HTTP/API запросов: 0. Изменений в IndexedDB: 0.` });
    log(`Сравнение завершено: ${report.groups.length} групп за ${Math.round(performance.now() - analysisStarted)} мс.`);
    log(`Итог: title pairs=${report.exactTitlePairs}, ID pairs=${report.externalIdPairs}, orphan source entries=${report.orphanSourceEntries}.`);
    logsNode.textContent = report.logs.map((item) =>
      `[${new Date(item.time).toLocaleTimeString()}] [${item.level.toUpperCase()}] ${item.message}`,
    ).join("\n");
    renderMetrics(report); filterInput.disabled = false; exportButton.disabled = false; copyButton.disabled = false; renderResults();
    statusNode.innerHTML = `<span class="good">Проверка завершена.</span> Библиотека не изменена. Время: ${totalMs} мс. Найдено групп: ${report.groups.length}.`;
    if (!report.groups.length) log("Совпадений по точным нормализованным названиям или внешним ID не обнаружено.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    statusNode.innerHTML = `<span class="bad">Проверка остановлена:</span> ${escapeHtml(message)}`;
    log("ОШИБКА: " + message);
  } finally { runButton.disabled = false; }
}
function downloadReport(): void {
  if (!report) return;
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = `mido-duplicate-audit-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  link.click(); URL.revokeObjectURL(url); log("Подробный JSON-отчёт скачан.");
}
async function copyLogs(): Promise<void> {
  if (!report) return;
  const payload = JSON.stringify({ summary: { animeCount: report.animeCount, groups: report.groups.length, exactTitlePairs: report.exactTitlePairs, externalIdPairs: report.externalIdPairs, recordsInGroups: report.recordsInGroups, orphanSourceEntries: report.orphanSourceEntries }, logs: report.logs, groups: report.groups }, null, 2);
  try { await navigator.clipboard.writeText(payload); log("Сводка, группы и логи скопированы."); }
  catch { logsNode.textContent += "\nБуфер обмена недоступен. Используй «Скачать подробный JSON»."; }
}
runButton.addEventListener("click", () => void runAudit());
exportButton.addEventListener("click", downloadReport);
copyButton.addEventListener("click", () => void copyLogs());
filterInput.addEventListener("input", renderResults);
