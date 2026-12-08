import { CatalogLibraryRepository } from "../storage/catalog-library-repository.js";
import {
  createUserLibraryEntry,
  createUserLibraryEntryId,
  type CatalogAnimeRecord,
  type ProviderLibraryEntry,
  type UserLibraryEntry,
} from "../core/catalog-library-model.js";
import type { AnimeStatus } from "../core/types.js";

const databaseInput = document.querySelector<HTMLInputElement>("#database")!;
const loadButton = document.querySelector<HTMLButtonElement>("#load")!;
const searchInput = document.querySelector<HTMLInputElement>("#search")!;
const filterSelect = document.querySelector<HTMLSelectElement>("#filter")!;
const previousButton = document.querySelector<HTMLButtonElement>("#previous")!;
const nextButton = document.querySelector<HTMLButtonElement>("#next")!;
const pageLabel = document.querySelector<HTMLElement>("#page")!;
const statusElement = document.querySelector<HTMLElement>("#status")!;
const summaryElement = document.querySelector<HTMLElement>("#summary")!;
const cardsElement = document.querySelector<HTMLElement>("#cards")!;

const PAGE_SIZE = 40;
const STATUSES: AnimeStatus[] = ["PLANNING", "WATCHING", "COMPLETED", "ON_HOLD", "DROPPED", "REWATCHING"];
const STATUS_LABELS: Record<AnimeStatus, string> = {
  PLANNING: "В планах",
  WATCHING: "Смотрю",
  COMPLETED: "Просмотрено",
  ON_HOLD: "Отложено",
  DROPPED: "Брошено",
  REWATCHING: "Пересматриваю",
};

let repository: CatalogLibraryRepository | null = null;
let catalog: CatalogAnimeRecord[] = [];
let libraryEntries: UserLibraryEntry[] = [];
let providerEntries: ProviderLibraryEntry[] = [];
let ownerId = "";
let pageIndex = 0;

function setStatus(message: string, error = false) {
  statusElement.textContent = message;
  statusElement.style.borderLeft = error ? "4px solid #c2410c" : "4px solid #16803c";
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function currentItems(): CatalogAnimeRecord[] {
  const query = searchInput.value.trim().toLocaleLowerCase();
  const filter = filterSelect.value;
  return catalog.filter((record) => {
    const entry = libraryEntries.find((item) => item.catalogAnimeId === record.id);
    if (filter === "listed" && !entry) return false;
    if (filter === "unlisted" && entry) return false;
    if (!query) return true;
    const identity = record.identity;
    const titleText = [identity.titles.english, identity.titles.romaji, identity.titles.native, ...identity.titles.synonyms]
      .filter(Boolean).join(" ").toLocaleLowerCase();
    const externalIds = Object.values(identity.externalIds).join(" ").toLocaleLowerCase();
    const providerIds = providerEntries.filter((item) => item.catalogAnimeId === record.id)
      .map((item) => item.externalId).join(" ").toLocaleLowerCase();
    return titleText.includes(query) || externalIds.includes(query) || providerIds.includes(query);
  });
}

function providerValue<T>(value: T | null, known: boolean): string {
  return known && value !== null ? String(value) : "неизвестно";
}

function renderProviderRows(catalogId: string): HTMLElement {
  const wrapper = make("div", "providers");
  const rows = providerEntries.filter((entry) => entry.catalogAnimeId === catalogId);
  if (!rows.length) {
    wrapper.textContent = "Внешние списки: записей нет";
    return wrapper;
  }
  wrapper.append(make("strong", "", "Внешние списки: "));
  for (const row of rows) {
    const label = make("span", "provider");
    const fields = row.fieldKnowledge;
    label.textContent = [
      row.provider,
      "#" + row.externalId,
      "статус " + providerValue(row.status, fields.status),
      "прогресс " + providerValue(row.progress, fields.progress),
      "оценка " + providerValue(row.score, fields.score),
      "избранное " + providerValue(row.favorite, fields.favorite),
    ].join(" · ");
    wrapper.append(label);
  }
  return wrapper;
}

function renderCard(record: CatalogAnimeRecord): HTMLElement {
  const card = make("article", "anime");
  const identity = record.identity;
  if (identity.posterUrl) {
    const poster = make("img", "poster");
    poster.src = identity.posterUrl;
    poster.alt = "";
    poster.loading = "lazy";
    poster.onerror = () => { poster.removeAttribute("src"); };
    card.append(poster);
  } else {
    card.append(make("div", "poster"));
  }

  const details = make("div", "details");
  const title = identity.titles.english || identity.titles.romaji || identity.titles.native || "Без названия";
  details.append(make("h2", "title", title));
  details.append(make("div", "muted", [
    identity.year ?? "год неизвестен",
    identity.format ?? "формат неизвестен",
    "Catalog ID: " + record.id,
  ].join(" · ")));

  const entry = libraryEntries.find((item) => item.catalogAnimeId === record.id);
  const controls = make("div", "controls");
  if (!entry) {
    const addButton = make("button", "", "Добавить в мою библиотеку");
    addButton.addEventListener("click", async () => {
      if (!repository || !ownerId) return;
      addButton.disabled = true;
      try {
        const created = createUserLibraryEntry({
          id: createUserLibraryEntryId() as UserLibraryEntry["id"],
          userId: ownerId as UserLibraryEntry["userId"],
          catalogAnimeId: record.id,
          status: "PLANNING",
          progress: 0,
          score: null,
          favorite: false,
        });
        await repository.saveLibraryEntry(created);
        libraryEntries.push(created);
        setStatus("Тайтл добавлен в личную библиотеку. Запись каталога и внешние данные сохранены отдельно.");
        render();
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Не удалось добавить тайтл.", true);
        addButton.disabled = false;
      }
    });
    controls.append(addButton);
  } else {
    const statusSelect = make("select");
    for (const value of STATUSES) {
      const option = make("option", "", STATUS_LABELS[value]);
      option.value = value;
      option.selected = entry.status === value;
      statusSelect.append(option);
    }
    const progressInput = make("input");
    progressInput.type = "number";
    progressInput.min = "0";
    progressInput.step = "1";
    progressInput.value = String(entry.progress);
    progressInput.setAttribute("aria-label", "Прогресс");
    const scoreInput = make("input");
    scoreInput.type = "number";
    scoreInput.min = "0";
    scoreInput.max = "100";
    scoreInput.step = "1";
    scoreInput.placeholder = "Оценка";
    scoreInput.value = entry.score === null ? "" : String(entry.score);
    scoreInput.setAttribute("aria-label", "Оценка");
    const favoriteLabel = make("label");
    const favoriteInput = make("input");
    favoriteInput.type = "checkbox";
    favoriteInput.checked = entry.favorite;
    favoriteLabel.append(favoriteInput, document.createTextNode(" Избранное"));
    const saveButton = make("button", "", "Сохранить");
    saveButton.addEventListener("click", async () => {
      if (!repository) return;
      const progress = Number(progressInput.value);
      const score = scoreInput.value.trim() === "" ? null : Number(scoreInput.value);
      if (!Number.isInteger(progress) || progress < 0 || (score !== null && (!Number.isFinite(score) || score < 0 || score > 100))) {
        setStatus("Проверь прогресс и оценку: прогресс целый и неотрицательный, оценка от 0 до 100.", true);
        return;
      }
      saveButton.disabled = true;
      try {
        const updated: UserLibraryEntry = {
          ...entry,
          status: statusSelect.value as AnimeStatus,
          progress,
          score,
          favorite: favoriteInput.checked,
          updatedAt: new Date().toISOString(),
        };
        await repository.saveLibraryEntry(updated);
        libraryEntries = libraryEntries.map((item) => item.id === entry.id ? updated : item);
        setStatus("Личные данные сохранены. Provider entries не изменялись.");
        render();
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Не удалось сохранить запись.", true);
        saveButton.disabled = false;
      }
    });
    const deleteButton = make("button", "danger", "Убрать из списка");
    deleteButton.addEventListener("click", async () => {
      if (!repository) return;
      deleteButton.disabled = true;
      try {
        await repository.deleteLibraryEntry(entry.id);
        libraryEntries = libraryEntries.filter((item) => item.id !== entry.id);
        setStatus("Личная запись удалена. Каталог и внешние записи оставлены без изменений.");
        render();
      } catch (error) {
        setStatus(error instanceof Error ? error.message : "Не удалось удалить запись.", true);
        deleteButton.disabled = false;
      }
    });
    controls.append(statusSelect, progressInput, scoreInput, favoriteLabel, saveButton, deleteButton);
  }

  details.append(controls, renderProviderRows(record.id));
  card.append(details);
  return card;
}

function render() {
  const items = currentItems();
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  pageIndex = Math.min(pageIndex, pages - 1);
  const visible = items.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE);
  cardsElement.replaceChildren(...visible.map(renderCard));
  if (!visible.length) cardsElement.append(make("div", "empty", "Ничего не найдено."));
  pageLabel.textContent = `Страница ${pageIndex + 1} / ${pages}`;
  previousButton.disabled = pageIndex === 0;
  nextButton.disabled = pageIndex >= pages - 1;
  summaryElement.replaceChildren(
    make("div", "metric", `Каталог: ${catalog.length}`),
    make("div", "metric", `Моя библиотека: ${libraryEntries.length}`),
    make("div", "metric", `Provider entries: ${providerEntries.length}`),
  );
}

async function loadDatabase() {
  loadButton.disabled = true;
  setStatus("Проверяю имя и существование изолированной базы…");
  repository?.close();
  repository = null;
  try {
    const name = databaseInput.value.trim();
    const opened = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const [metadata, catalogRows, libraryRows, providerRows] = await Promise.all([
      opened.getMigrationMetadata(),
      opened.listCatalogAnime(),
      opened.listLibraryEntries(),
      opened.listProviderEntries(),
    ]);
    const value = metadata?.value as { ownerId?: unknown } | undefined;
    if (typeof value?.ownerId !== "string" || !value.ownerId) {
      opened.close();
      throw new Error("В migration metadata отсутствует ownerId. База открыта только для чтения и не подключена.");
    }
    repository = opened;
    ownerId = value.ownerId;
    catalog = catalogRows.sort((a, b) =>
      (a.identity.titles.english || a.identity.titles.romaji || a.identity.titles.native || "").localeCompare(
        b.identity.titles.english || b.identity.titles.romaji || b.identity.titles.native || "",
      ),
    );
    libraryEntries = libraryRows;
    providerEntries = providerRows;
    searchInput.disabled = false;
    filterSelect.disabled = false;
    previousButton.disabled = false;
    nextButton.disabled = false;
    pageIndex = 0;
    render();
    setStatus(`Тестовая база открыта: ${name}. Загружено ${catalog.length} catalog, ${libraryEntries.length} library entries, ${providerEntries.length} provider entries. Основная БД не открывалась.`);
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "Не удалось открыть тестовую базу.", true);
    cardsElement.replaceChildren();
    summaryElement.replaceChildren();
    searchInput.disabled = true;
    filterSelect.disabled = true;
    previousButton.disabled = true;
    nextButton.disabled = true;
  } finally {
    loadButton.disabled = false;
  }
}

loadButton.addEventListener("click", () => { void loadDatabase(); });
searchInput.addEventListener("input", () => { pageIndex = 0; render(); });
filterSelect.addEventListener("change", () => { pageIndex = 0; render(); });
previousButton.addEventListener("click", () => { pageIndex = Math.max(0, pageIndex - 1); render(); });
nextButton.addEventListener("click", () => { pageIndex += 1; render(); });
window.addEventListener("beforeunload", () => repository?.close());
