import { Resolver } from "node:dns";
import { get as httpsGet } from "node:https";

const SITE = "https://animego.me";
const ANIMEGO_DEBUG = process.env.MIDO_DEV_MODE === "1";

function logAnimeGoSearch(stage, details) {
  if (!ANIMEGO_DEBUG) return;
  console.info("[AnimeGO search]", stage, JSON.stringify(details));
}

const DNS_SERVERS = ["1.1.1.1", "8.8.8.8"];
const DNS_CACHE_TTL_MS = 5 * 60 * 1000;
const TITLE_METADATA_CACHE_TTL_MS = 15 * 60 * 1000;
const titleMetadataCache = new Map();
let cachedAddress = null;
let cachedAddressUntil = 0;

export function resolve4Async(resolver, hostname) {
  return new Promise((resolve, reject) => {
    resolver.resolve4(hostname, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses);
    });
  });
}

async function resolveAnimeGoAddress() {
  if (cachedAddress && Date.now() < cachedAddressUntil) return cachedAddress;
  let lastError;
  for (const server of DNS_SERVERS) {
    const resolver = new Resolver();
    resolver.setServers([server]);
    try {
      let timer;
      const addresses = await Promise.race([
        resolve4Async(resolver, "animego.me"),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            resolver.cancel();
            reject(new Error("Тайм-аут DNS AnimeGO (5 секунд)."));
          }, 5000);
        }),
      ]).finally(() => clearTimeout(timer));
      const [address] = addresses;
      if (!address) throw new Error("Публичный DNS не вернул IPv4-адрес AnimeGO.");
      cachedAddress = address;
      cachedAddressUntil = Date.now() + DNS_CACHE_TTL_MS;
      return address;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error("Не удалось разрешить animego.me через публичные DNS-серверы: " +
    (lastError instanceof Error ? lastError.message : String(lastError)));
}

function requestAnimeGo(url, { headers = {} } = {}) {
  const target = new URL(url);
  if (target.protocol !== "https:" || target.hostname !== "animego.me") {
    return Promise.reject(new Error("AnimeGO request заблокирован: недопустимый адрес."));
  }
  return resolveAnimeGoAddress().then((address) => new Promise((resolve, reject) => {
    const req = httpsGet(target, {
      headers,
      lookup(_hostname, options, callback) {
        if (options?.all) callback(null, [{ address, family: 4 }]);
        else callback(null, address, 4);
      },
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => {
        const status = response.statusCode || 0;
        resolve({
          ok: status >= 200 && status < 300,
          status,
          text: async () => body,
          json: async () => JSON.parse(body),
        });
      });
    });
    const totalTimeout = setTimeout(() => req.destroy(new Error("AnimeGO не ответил за 15 секунд. Попробуй ещё раз.")), 15000);
    req.on("close", () => clearTimeout(totalTimeout));
    req.on("error", (error) => {
      clearTimeout(totalTimeout);
      reject(error);
    });
  }));
}

function decodeHtml(value) {
  return String(value || "")
    .replace(/&amp;/gi, "&").replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

function attr(tag, name) {
  const match = String(tag).match(new RegExp("\\b" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i"));
  return match ? decodeHtml(match[1] ?? match[2] ?? match[3] ?? "") : "";
}function stripTags(value) {
  return decodeHtml(String(value || "").replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ").trim();
}

function safeUrl(value, base = SITE) {
  try {
    const url = new URL(value, base);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch { return null; }
}

function posterWidthFromUrl(value) {
  try {
    const url = new URL(value, SITE);
    const pathSize = url.pathname.match(/(?:^|[\/_-])(\d{2,4})x(\d{2,4})(?=$|[\/_.-])/i);
    const queryWidth = Number(url.searchParams.get("w") || url.searchParams.get("width")) || 0;
    return queryWidth || Number(pathSize?.[1]) || 0;
  } catch {
    return 0;
  }
}

function posterFromCard(card) {
  const source = String(card || "");
  const candidates = [];
  let order = 0;
  const addCandidate = (value, width = 0, priority = 0) => {
    if (!value) return;
    candidates.push({ value, width: Math.max(width, posterWidthFromUrl(value)), priority, order: order++ });
  };
  const tags = [...source.matchAll(/<[a-z][\w:-]*\b[^>]*>/gi)].map((match) => match[0]);
  const attributes = ["data-original", "data-original-src", "data-lazy-src", "data-src", "data-cfsrc", "data-image", "data-poster", "data-background", "data-bg", "src"];
  for (const tag of tags) {
    attributes.forEach((name, index) => addCandidate(attr(tag, name), 0, attributes.length - index));
    for (const name of ["data-srcset", "srcset"]) {
      const value = attr(tag, name);
      if (!value) continue;
      const choices = value.split(",").map((entry) => {
        const [url, descriptor] = entry.trim().split(/\s+/);
        const width = Number(descriptor?.replace(/w$/i, "")) || 0;
        return { url, width };
      }).filter((entry) => entry.url);
      for (const choice of choices) addCandidate(choice.url, choice.width, 20);
    }
    const style = attr(tag, "style");
    const background = style.match(/(?:background(?:-image)?|--poster)\s*:\s*url\((['"]?)(.*?)\1\)/i)?.[2];
    addCandidate(background, 0, 1);
  }
  for (const match of source.matchAll(/\bstyle\s*=\s*(?:(['"])(.*?)\1|([^\s>]+))/gi)) {
    const style = match[2] ?? match[3] ?? "";
    const background = style.match(/(?:background(?:-image)?|--poster)\s*:\s*url\((['"]?)(.*?)\1\)/i)?.[2];
    addCandidate(background, 0, 1);
  }

  const valid = [];
  for (const candidate of candidates) {
    const value = decodeHtml(candidate.value).trim();
    if (!value || /^(?:data:|blob:|javascript:)/i.test(value) || /(?:placeholder|no[-_]?image|default[-_]?poster)/i.test(value)) continue;
    const safe = safeUrl(value);
    if (!safe) continue;
    const parsed = new URL(safe);
    if (parsed.pathname.length <= 1) continue;
    const trustedImageHost = ["cdngos.com", "animego.me", "animego.org", "animego.online"]
      .some((domain) => parsed.hostname === domain || parsed.hostname.endsWith("." + domain));
    if (trustedImageHost && parsed.protocol === "http:") parsed.protocol = "https:";
    valid.push({ ...candidate, url: parsed.toString(), width: Math.max(candidate.width, posterWidthFromUrl(parsed.toString())) });
  }

  if (valid.length === 0) return null;
  // Prefer the largest explicitly advertised variant. If the page exposes no
  // dimensions, retain the original data-original/data-src preference order.
  const sized = valid.filter((candidate) => candidate.width > 0);
  const pool = sized.length > 0 ? sized : valid;
  pool.sort((a, b) => b.width - a.width || b.priority - a.priority || a.order - b.order);
  return pool[0]?.url ?? null;
}

function ratingFromCard(card) {
  const source = String(card || "");
  const candidates = [];
  const scripts = [...source.matchAll(/<script\b[^>]*type\s*=\s*(['"])application\/ld\+json\1[^>]*>([\s\S]*?)<\/script>/gi)];
  for (const script of scripts) {
    try {
      const data = JSON.parse(script[2]);
      const records = Array.isArray(data) ? data : [data];
      for (const record of records) {
        const value = Number(record?.aggregateRating?.ratingValue ?? record?.ratingValue);
        if (Number.isFinite(value)) candidates.push(value);
      }
    } catch { /* Ignore malformed optional card metadata. */ }
  }

  const tags = [...source.matchAll(/<([a-z][\w:-]*)\b[^>]*>/gi)].map((match) => match[0]);
  for (const tag of tags) {
    const className = attr(tag, "class");
    const itemProp = attr(tag, "itemprop").toLowerCase();
    const isRatingElement = /(?:^|[\s_-])(rating|rate|score)(?:$|[\s_-])/i.test(className) ||
      itemProp === "ratingvalue" || attr(tag, "data-rating") || attr(tag, "data-score");
    if (!isRatingElement) continue;
    for (const name of ["content", "data-rating", "data-score", "data-value", "title", "aria-label"]) {
      const raw = attr(tag, name);
      if (!raw) continue;
      const match = raw.replace(",", ".").match(/(?:^|[^\d])(10(?:\.0+)?|[0-9](?:\.[0-9]+)?)(?:$|[^\d])/);
      if (match) candidates.push(Number(match[1]));
    }
  }

  const ratingText = tags
    .filter((tag) => /(?:rating|rate|score)/i.test(attr(tag, "class")) || attr(tag, "itemprop").toLowerCase() === "ratingvalue")
    .map((tag) => {
      const name = tag.match(/^<([a-z][\w:-]*)/i)?.[1];
      if (!name) return "";
      const start = source.indexOf(tag);
      const closeIndex = source.toLowerCase().indexOf("</" + name.toLowerCase() + ">", start + tag.length);
      return closeIndex < 0 ? "" : source.slice(start + tag.length, closeIndex);
    }).join(" ");
  const textMatch = stripTags(ratingText).replace(",", ".").match(/(?:^|[^\d])(10(?:\.0+)?|[0-9](?:\.[0-9]+)?)(?:\s*(?:\/\s*10|из\s*10))?/i);
  if (textMatch) candidates.push(Number(textMatch[1]));

  const valid = candidates.filter((value) => Number.isFinite(value) && value >= 0 && value <= 10);
  return valid.length ? valid[0] : null;
}

function normalizeAnimeGoSearchText(value) {
  const cyrillicToLatin = {
    а:"a", б:"b", в:"v", г:"g", д:"d", е:"e", ё:"yo", ж:"zh", з:"z", и:"i",
    й:"y", к:"k", л:"l", м:"m", н:"n", о:"o", п:"p", р:"r", с:"s", т:"t",
    у:"u", ф:"f", х:"kh", ц:"ts", ч:"ch", ш:"sh", щ:"shch", ъ:"", ы:"y",
    ь:"", э:"e", ю:"yu", я:"ya",
  };
  return decodeHtml(String(value || ""))
    .toLocaleLowerCase("ru")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[а-яё]/g, (letter) => cyrillicToLatin[letter] ?? letter)
    .replace(/ё/g, "yo")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function animeGoSimilarity(query, candidate) {
  const q = normalizeAnimeGoSearchText(query);
  const value = normalizeAnimeGoSearchText(candidate);
  if (!q || !value) return 0;
  if (q === value) return 1;
  if (value.includes(q) || q.includes(value)) return 0.96;

  const qTokens = q.split(" ").filter((token) => token.length > 1);
  const vTokens = value.split(" ").filter((token) => token.length > 1);
  const tokenScore = qTokens.length
    ? qTokens.filter((token) => vTokens.some((other) =>
        other === token || other.startsWith(token) || token.startsWith(other) ||
        (token.length >= 5 && other.length >= 5 && (token.includes(other) || other.includes(token)))
      )).length / qTokens.length
    : 0;

  // Work on Unicode code points so Japanese, Korean and other scripts are not
  // discarded by an ASCII-only tokenizer. This is especially important for
  // Japanese titles, which are commonly written without spaces.
  const grams = (text) => {
    const padded = [" ", " ", ...Array.from(text), " ", " "];
    const result = new Set();
    for (let i = 0; i <= padded.length - 3; i += 1) result.add(padded.slice(i, i + 3).join(""));
    return result;
  };
  const a = grams(q);
  const b = grams(value);
  let overlap = 0;
  for (const gram of a) if (b.has(gram)) overlap += 1;
  const dice = (2 * overlap) / (a.size + b.size);
  return Math.max(tokenScore * 0.82, dice);
}

export function inspectAnimeGoSearchHtml(html) {
  const source = String(html || "");
  const containerPattern = /<(div|article)\b[^>]*>/gi;
  const containers = [];
  let match;
  while ((match = containerPattern.exec(source))) {
    const classes = attr(match[0], "class").split(/\s+/u);
    if (classes.includes("ani-grid__item") ||
        (match[1].toLowerCase() === "article" && classes.includes("catalog-result"))) {
      containers.push({ index: match.index });
    }
  }
  const animeLinks = [...source.matchAll(/<a\b[^>]*href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi)]
    .map((entry) => {
      const href = decodeHtml(entry[1] || entry[2] || entry[3] || "");
      let pathname = "";
      try { pathname = new URL(href, SITE).pathname; } catch {}
      if (!/^\/anime\/[^/]+\/?$/u.test(pathname)) return null;
      const openingTag = entry[0].slice(0, entry[0].indexOf(">") + 1);
      return { title: attr(openingTag, "title") || stripTags(entry[4]) || "", url: safeUrl(href) };
    }).filter(Boolean);
  const parsedItems = parseAnimeGoSearch(source);
  return {
    htmlLength: source.length,
    resultContainerCount: containers.length,
    parsedResultCount: parsedItems.length,
    animeLinkCount: animeLinks.length,
    resultTitles: parsedItems.slice(0, 30).map((item) => item.title),
    animeLinks: animeLinks.slice(0, 20),
    containerFragment: containers.length
      ? source.slice(containers[0].index, Math.min(source.length, containers[0].index + 5000))
      : source.slice(0, 1800),
  };
}

export function parseAnimeGoSearch(html) {
  const source = String(html || "");
  const results = [];
  const seen = new Set();
  const cards = [];
  // Current AnimeGO navbar search returns a JSON envelope whose data.content
  // contains anchors with the ajax-search__item class.
  const ajaxCardPattern = /<a\b[^>]*class\s*=\s*(?:"[^"]*\bajax-search__item\b[^"]*"|'[^']*\bajax-search__item\b[^']*')[^>]*>[\s\S]*?<\/a>/gi;
  cards.push(...[...source.matchAll(ajaxCardPattern)].map((match) => match[0]));
  // Keep support for the full catalog HTML and older site templates.
  if (!cards.length) {
    const tagPattern = /<(div|article)\b[^>]*>/gi;
    const cardStarts = [];
    let tagMatch;
    while ((tagMatch = tagPattern.exec(source))) {
      const classes = attr(tagMatch[0], "class").split(/\s+/u);
      if (classes.includes("ani-grid__item") ||
          (tagMatch[1].toLowerCase() === "article" && classes.includes("catalog-result"))) {
        cardStarts.push(tagMatch.index);
      }
    }
    for (let index = 0; index < cardStarts.length; index += 1) {
      cards.push(source.slice(cardStarts[index], cardStarts[index + 1] ?? source.length));
    }
  }

  for (const card of cards) {
    const anchorMatch = card.match(/<a\b[^>]*>[\s\S]*?<\/a>/i);
    if (!anchorMatch) continue;
    const openingTag = anchorMatch[0].slice(0, anchorMatch[0].indexOf(">") + 1);
    const href = attr(openingTag, "href");
    const selectedUrl = safeUrl(href);
    if (!selectedUrl || seen.has(selectedUrl)) continue;
    const pathname = new URL(selectedUrl).pathname;
    if (!/^\/anime\/[^/]+\/?$/u.test(pathname)) continue;
    const slug = pathname.split("/").filter(Boolean).at(-1) || "";
    if (/^(top-250|ongoing|random|season-\d{4})$/i.test(slug)) continue;

    const image = card.match(/<img\b[^>]*>/i)?.[0] || "";
    const titleElement = card.match(/<[^>]*class\s*=\s*(?:"[^"]*\bajax-search__item-title\b[^"]*"|'[^']*\bajax-search__item-title\b[^']*')[^>]*>([\s\S]*?)<\/[^>]+>/i);
    const subtitleElement = card.match(/<div\b[^>]*class\s*=\s*(?:"[^"]*\bsmall\b[^"]*"|'[^']*\bsmall\b[^']*')[^>]*>([\s\S]*?)<\/div>/i);
    const titleFromSlug = slug.replace(/-\d+$/, "").replace(/[-_]+/g, " ").trim();
    const title = stripTags(titleElement?.[1] || "") || attr(openingTag, "title") ||
      attr(image, "alt") || stripTags(anchorMatch[0].slice(openingTag.length)) || titleFromSlug;
    if (!title || title.length < 2) continue;

    const aliases = [...new Set([
      stripTags(subtitleElement?.[1] || ""),
      attr(image, "alt"),
      ...[...card.matchAll(/<a\b[^>]*>/gi)].map((entry) => attr(entry[0], "title")),
    ].map((value) => String(value || "").trim()).filter((value) => value && value !== title))];
    const plainText = stripTags(card);
    const yearMatch = (slug + " " + plainText).match(/\b(19|20)\d{2}\b/);
    const format = /фильм|movie/i.test(plainText) ? "MOVIE"
      : /\bova\b/i.test(plainText) ? "OVA"
      : /\bona\b/i.test(plainText) ? "ONA"
      : /\btv\b|сериал|сезон/i.test(plainText) ? "TV"
      : undefined;
    const rating = ratingFromCard(card);
    results.push({
      provider: "animego", externalId: slug, url: selectedUrl, title,
      alternativeTitles: aliases.slice(0, 8), posterUrl: posterFromCard(card),
      ...(yearMatch ? { year: Number(yearMatch[0]) } : {}),
      ...(format ? { format } : {}),
      ...(rating !== null ? { rating } : {}),
    });
    seen.add(selectedUrl);
  }
  return results.slice(0, 30);
}
function animeGoDetailField(html, label) {
  const heading = html.search(/<h1\b/i);
  const source = heading >= 0 ? html.slice(heading) : html;
  const escapedLabel = label.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&");
  const labelMatch = new RegExp(escapedLabel + "\\s*:?\\s*", "i").exec(source);
  if (!labelMatch) return "";
  const valueStart = labelMatch.index + labelMatch[0].length;
  const voidTags = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
  const stack = [];
  const tagPattern = /<(\/?)([a-z][\w:-]*)\b[^>]*>/gi;
  let tagMatch;
  while ((tagMatch = tagPattern.exec(source)) && tagMatch.index < labelMatch.index) {
    const name = tagMatch[2].toLowerCase();
    if (tagMatch[1]) {
      const openIndex = stack.map((item) => item.name).lastIndexOf(name);
      if (openIndex >= 0) stack.splice(openIndex);
    } else if (!voidTags.has(name) && !/\/\s*>$/.test(tagMatch[0])) {
      stack.push({ name, start: tagMatch.index });
    }
  }
  const containers = [...stack].reverse().filter((item) =>
    ["div", "li", "tr", "dd", "dt", "dl", "p", "section", "article"].includes(item.name),
  );
  for (const container of containers) {
    const sameTag = new RegExp("</?" + container.name + "\\b[^>]*>", "ig");
    sameTag.lastIndex = container.start;
    let depth = 0;
    let rowEnd = source.length;
    let rowTag;
    while ((rowTag = sameTag.exec(source))) {
      if (/^<\//.test(rowTag[0])) depth -= 1;
      else if (!/\/\s*>$/.test(rowTag[0])) depth += 1;
      if (depth === 0) {
        rowEnd = rowTag.index;
        break;
      }
    }
    const value = stripTags(source.slice(valueStart, rowEnd))
      .replace(/^[\s:,-]+|[\s,;]+$/g, "").trim();
    if (value) return value;
  }
  const nextLabel = /(?:>|\s)(?:Тип|Эпизоды|Статус|Жанр|Темы|Первоисточник|Сезон|Выпуск|Рейтинг MPAA|Возрастные ограничения|Возрастной рейтинг|Возрастное ограничение|Длительность|Студия|Страна|Автор оригинала|Автор|Режиссёр|Режиссер|Сценарист|Композитор|Продюсер)\s*:?\s*/ig;
  nextLabel.lastIndex = valueStart;
  const next = nextLabel.exec(source);
  const valueEnd = next ? source.lastIndexOf("<", next.index) : source.length;
  return stripTags(source.slice(valueStart, valueEnd >= valueStart ? valueEnd : source.length))
    .replace(/^[\s:,-]+|[\s,;]+$/g, "").trim();
}
function animeGoFormat(value) {
  const text = String(value || "").toLowerCase();
  if (/фильм|movie/.test(text)) return "MOVIE";
  if (/\bova\b/.test(text)) return "OVA";
  if (/\bona\b/.test(text)) return "ONA";
  if (/спешл|special/.test(text)) return "SPECIAL";
  if (/музык|music/.test(text)) return "MUSIC";
  if (/сериал|tv|сезон/.test(text)) return "TV";
  return undefined;
}

function animeGoReleaseStatus(value) {
  const text = String(value || "").toLowerCase();
  if (/онгоинг|выходит|выходят/.test(text)) return "ONGOING";
  if (/анонс|скоро|запланирован/.test(text)) return "ANNOUNCED";
  if (/вышел|заверш|выпущен/.test(text)) return "RELEASED";
  return undefined;
}

function animeGoAgeRating(value) {
  const text = String(value || "").toUpperCase().replace(/\s/g, "");
  if (/R-17|R17/.test(text)) return "R17";
  if (/R\+|18\+|18PLUS/.test(text)) return "R+";
  if (/PG-13|PG13|13\+/.test(text)) return "PG13";
  if (/PG|6\+/.test(text)) return "PG";
  if (/G|0\+/.test(text)) return "G";
  return null;
}

function animeGoDate(value, jsonLdDate) {
  const isValidDate = (candidate) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return false;
    const parsed = new Date(candidate + "T00:00:00.000Z");
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === candidate;
  };
  const iso = String(jsonLdDate || "").match(/\b(19|20)\d{2}-\d{2}-\d{2}\b/)?.[0];
  if (iso && isValidDate(iso)) return iso;
  const text = String(value || "").toLowerCase();
  const match = text.match(/(?:с\s*)?(\d{1,2})\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)\s+(\d{4})/i);
  if (!match) return null;
  const months = ["января","февраля","марта","апреля","мая","июня","июля","августа","сентября","октября","ноября","декабря"];
  const month = months.indexOf(match[2]) + 1;
  if (month <= 0) return null;
  const candidate = match[3] + "-" + String(month).padStart(2, "0") + "-" + String(Number(match[1])).padStart(2, "0");
  return isValidDate(candidate) ? candidate : null;
}

function animeGoGenres(html, jsonLdGenres) {
  if (Array.isArray(jsonLdGenres) && jsonLdGenres.length) return jsonLdGenres.map(String);
  const field = animeGoDetailField(html, "Жанр");
  return [...new Set(field.split(/[,·]/).map((value) => value.trim()).filter(Boolean))];
}

function animeGoAverageScore(html, jsonLd) {
  const jsonRating = Number(jsonLd?.aggregateRating?.ratingValue);
  if (Number.isFinite(jsonRating) && jsonRating > 0 && jsonRating <= 10) return jsonRating;
  const cardRating = ratingFromCard(html);
  return typeof cardRating === "number" && cardRating > 0 && cardRating <= 10 ? cardRating : null;
}
export function parseAnimeGoDetail(html, url) {
  const canonicalTag = html.match(/<link\b[^>]*rel\s*=\s*(['"])canonical\1[^>]*>/i)?.[0] || "";
  const ogTitleTag = html.match(/<meta\b[^>]*property\s*=\s*(['"])og:title\1[^>]*>/i)?.[0] || "";
  const ogImageTag = html.match(/<meta\b[^>]*property\s*=\s*(['"])og:image\1[^>]*>/i)?.[0] || "";
  const descTag = html.match(/<meta\b[^>]*name\s*=\s*(['"])description\1[^>]*>/i)?.[0] || "";
  const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || "";
  const canonical = safeUrl(attr(canonicalTag, "href") || url);
  const title = stripTags(h1) || stripTags(attr(ogTitleTag, "content")).replace(/\s*[-|].*$/, "");
  if (!canonical || !title) throw new Error("AnimeGO не вернул распознаваемую публичную карточку аниме.");
  const jsonLdRaw = html.match(/<script\b[^>]*type\s*=\s*(['"])application\/ld\+json\1[^>]*>([\s\S]*?)<\/script>/i)?.[2] || "";
  let jsonLd = {};
  try { jsonLd = JSON.parse(jsonLdRaw); } catch {}
  const typeText = animeGoDetailField(html, "Тип");
  const statusText = animeGoDetailField(html, "Статус");
  const ageText = [
    "Возрастные ограничения",
    "Возрастное ограничение",
    "Возрастной рейтинг",
    "Рейтинг MPAA",
    "MPAA",
  ].map((label) => animeGoDetailField(html, label)).find(Boolean) || "";
  const releaseText = animeGoDetailField(html, "Выпуск");
  const themeText = animeGoDetailField(html, "Темы");
  const sourceMaterial = animeGoDetailField(html, "Первоисточник");
  const studioText = animeGoDetailField(html, "Студия");
  const countryOfOrigin = animeGoDetailField(html, "Страна");
  const seasonText = animeGoDetailField(html, "Сезон").toLowerCase();
  const durationText = animeGoDetailField(html, "Длительность");
  const staff = [
    ...["Автор оригинала", "Автор"].flatMap((label) => animeGoDetailField(html, label).split(/[,·]/).map((name) => name.trim()).filter(Boolean).map((name) => ({ name, role: "author" }))),
    ...["Режиссёр", "Режиссер"].flatMap((label) => animeGoDetailField(html, label).split(/[,·]/).map((name) => name.trim()).filter(Boolean).map((name) => ({ name, role: "director" }))),
    ...animeGoDetailField(html, "Сценарист").split(/[,·]/).map((name) => name.trim()).filter(Boolean).map((name) => ({ name, role: "screenplay" })),
    ...animeGoDetailField(html, "Композитор").split(/[,·]/).map((name) => name.trim()).filter(Boolean).map((name) => ({ name, role: "music" })),
  ];
  const producers = animeGoDetailField(html, "Продюсер").split(/[,·]/).map((name) => name.trim()).filter(Boolean).map((name) => ({ name }));
  const yearFromJsonLd = Number(String(jsonLd.datePublished || "").slice(0, 4)) || null;
  const yearFromRelease = Number(releaseText.match(/\b(?:19|20)\d{2}\b/)?.[0]) || null;
  const year = yearFromJsonLd || yearFromRelease || null;
  const genres = animeGoGenres(html, jsonLd.genre);
  const rating = animeGoAverageScore(html, jsonLd);
  const slug = new URL(canonical).pathname.split("/").filter(Boolean).at(-1) || canonical;
  const id = slug.match(/-(\d+)$/)?.[1] || slug;
  const ogPoster = safeUrl(attr(ogImageTag, "content"));
  const poster = ogPoster && new URL(ogPoster).pathname.length > 1 ? ogPoster : posterFromCard(html);
  const format = animeGoFormat(typeText);
  const ageRating = animeGoAgeRating(ageText);
  const releaseStatus = animeGoReleaseStatus(statusText);
  const season = /зим|winter/.test(seasonText) ? "WINTER" : /весн|spring/.test(seasonText) ? "SPRING" : /лет|summer/.test(seasonText) ? "SUMMER" : /осен|fall|autumn/.test(seasonText) ? "FALL" : null;
  const seasonYear = Number(seasonText.match(/\b(?:19|20)\d{2}\b/)?.[0]) || null;
  const durationMinutes = Number(durationText.match(/\d+/)?.[0]) || null;
  const themes = [...new Set(themeText.split(/[,·]/).map((value) => value.trim()).filter(Boolean))];
  const studios = [...new Set(studioText.split(/[,·]/).map((value) => value.trim()).filter(Boolean))].map((name) => ({ name }));
  const startDate = animeGoDate(releaseText, jsonLd.datePublished);
  const episodeCount = Number(jsonLd.numberOfEpisodes) || Number(animeGoDetailField(html, "Эпизоды").match(/\d+/)?.[0]) || null;
  const alternateName = String(jsonLd.alternateName || "");
  const description = stripTags(attr(descTag, "content")) || null;
  const startDateParts = startDate ? {
    year: Number(startDate.slice(0, 4)),
    month: Number(startDate.slice(5, 7)),
    day: Number(startDate.slice(8, 10)),
  } : undefined;
  return {
    provider: "animego",
    externalId: id,
    url: canonical,
    title,
    alternativeTitles: [alternateName].filter(Boolean),
    posterUrl: poster,
    description,
    year,
    episodeCount,
    rating,
    identity: {
      id: "animego:" + id,
      titles: { romaji: title, synonyms: [alternateName].filter(Boolean) },
      externalIds: { animego: id },
      year,
      ...(format ? { format } : {}),
      episodes: episodeCount,
      synopsis: description,
      ...(startDateParts ? { startDateParts } : {}),
      genres,
      ...(themes.length ? { themes } : {}),
      ...(studios.length ? { studios } : {}),
      ...(staff.length ? { staff } : {}),
      ...(producers.length ? { producers } : {}),
      ...(sourceMaterial ? { sourceMaterial } : {}),
      ...(countryOfOrigin ? { countryOfOrigin } : {}),
      ...(durationMinutes ? { durationMinutes } : {}),
      ...(season ? { season } : {}),
      ...(seasonYear ? { seasonYear } : {}),
      ageRating,
      posterUrl: poster,
      posterSource: poster ? "AnimeGO" : null,
      averageScore: rating,
      ...(typeof rating === "number" ? { providerScores: { animego: {
        averageScore: { value: rating, scale: 10, normalizedValue: Math.round(rating * 1000) / 100, kind: "average" },
      } } } : {}),
      providerMetadata: { animego: { rawAgeRating: ageRating ?? null, releaseStatus: releaseStatus ?? null, rawSeason: seasonText || null, rawStudio: studioText || null, rawSourceMaterial: sourceMaterial || null } },
      startDate,
      ...(releaseStatus ? { releaseStatus } : {}),
    },
  };
}
function playerContent(payload) {
  const content = payload?.data?.content;
  if (typeof content !== "string") throw new Error("AnimeGO вернул список эпизодов в неожиданном формате.");
  return content;
}

export function parseAnimeGoVoices(payload, episodeIds = []) {
  const content = playerContent(payload);
  const voices = [];
  // AnimeGO has rendered player choices as buttons and generic elements across site revisions.
  // The stable contract is data-player, not the tag name.
  const playerPattern = /<[a-z][\w:-]*\b[^>]*\bdata-player\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)[^>]*>/gi;
  let match;
  while ((match = playerPattern.exec(content))) {
    const tag = match[0];
    const rawEmbed = attr(tag, "data-player").trim();
    const name = decodeHtml(attr(tag, "data-translation-title")).replace(/\s*\(ошибка\)\s*$/i, "").trim();
    if (!rawEmbed || !name) continue;
    const embed = safeUrl(rawEmbed);
    if (!embed) continue;
    const playerName = decodeHtml(attr(tag, "data-provider-title")).trim() || "Неизвестный плеер";
    const translationId = attr(tag, "data-ptranslation");
    voices.push({
      externalId: [translationId || name, playerName, voices.length + 1].join(":"),
      name,
      playerName,
      playerUrl: embed,
      ...(episodeIds.length ? { episodeIds: [...episodeIds] } : {}),
    });
  }
  return voices;
}

export function parseAnimeGoPlayer(payload, titleUrl) {
  const content = playerContent(payload);
  const episodes = [];
  const activeEpisodeIds = [];
  // Keep discovery tied to data attributes, not a presentation-only CSS class.
  const episodePattern = /<[a-z][\w:-]*\b[^>]*>/gi;
  let match;
  while ((match = episodePattern.exec(content))) {
    const tag = match[0];
    const number = Number(attr(tag, "data-episode-number"));
    const id = attr(tag, "data-episode");
    if (!Number.isFinite(number) || number <= 0 || !/^\d+$/.test(id)) continue;
    if (attr(tag, "class").split(/\s+/u).includes("active") || attr(tag, "aria-current") === "true") {
      activeEpisodeIds.push(id);
    }
    episodes.push({
      externalId: id,
      number,
      title: attr(tag, "data-episode-title") || null,
      url: titleUrl,
      seasonNumber: Number(attr(tag, "data-season")) || 1,
    });
  }
  episodes.sort((a, b) => a.seasonNumber - b.seasonNumber || a.number - b.number);
  const uniqueEpisodes = [...new Map(episodes.map((episode) => [episode.externalId, episode])).values()];
  // The player choices belong to the active episode, not every episode in the title.
  return { episodes: uniqueEpisodes, voices: parseAnimeGoVoices(payload, activeEpisodeIds) };
}

export async function handleAnimeGoRequest(request, response, url, deps) {
  const { sendJson } = deps;
  const requestAnimeGoImpl = deps.request || requestAnimeGo;
  const method = request.method || "GET";
  if (!url.pathname.startsWith("/api/animego/")) return false;
  if (method !== "GET") return sendJson(response, 405, { error: "AnimeGO поддерживает только чтение публичного каталога." });
  const headers = {
    Accept: "text/html,application/json;q=0.9,*/*;q=0.8",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36",
  };
  try {
    if (url.pathname === "/api/animego/poster") {
      const raw = String(url.searchParams.get("url") || "");
      let target;
      try { target = new URL(raw); } catch { return sendJson(response, 400, { error: "Некорректный адрес постера AnimeGO." }); }
      const allowedHost = (hostname) => ["cdngos.com", "animego.me", "animego.org", "animego.online"].some((domain) => hostname === domain || hostname.endsWith("." + domain));
      if (target.protocol !== "https:" || !allowedHost(target.hostname)) {
        return sendJson(response, 400, { error: "Источник постера AnimeGO не разрешён." });
      }
      const imageFetcher = deps.fetch || fetch;
      // Poster hosts occasionally stall or rate-limit. Bound both the response
      // headers and body read so one bad CDN image cannot hang a catalog card.
      const imageSignal = AbortSignal.timeout(12000);
      let image;
      try {
        image = await imageFetcher(target.toString(), {
          headers: { ...headers, Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8", Referer: SITE + "/" },
          redirect: "follow",
          signal: imageSignal,
        });
      } catch (error) {
        if (imageSignal.aborted) throw new Error("CDN AnimeGO не отдал постер за 12 секунд.");
        throw error;
      }
      const finalUrl = new URL(image.url || target.toString());
      if (!image.ok) throw new Error("AnimeGO poster: HTTP " + image.status);
      if (finalUrl.protocol !== "https:" || !allowedHost(finalUrl.hostname)) {
        return sendJson(response, 502, { error: "AnimeGO перенаправил постер на неизвестный источник." });
      }
      const contentType = image.headers?.get("content-type") || "application/octet-stream";
      if (!contentType.toLowerCase().startsWith("image/")) {
        return sendJson(response, 502, { error: "AnimeGO вместо изображения вернул другой тип данных." });
      }
      let bytes;
      try {
        bytes = Buffer.from(await image.arrayBuffer());
      } catch (error) {
        if (imageSignal.aborted) throw new Error("Загрузка файла постера AnimeGO превысила 12 секунд.");
        throw error;
      }
      if (bytes.length > 8 * 1024 * 1024) return sendJson(response, 413, { error: "Постер AnimeGO превышает допустимый размер." });
      response.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": String(bytes.length),
        "Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(bytes);
      return true;
    }
    if (url.pathname === "/api/animego/search") {
      const query = String(url.searchParams.get("q") || "").trim();
      if (query.length < 2 || query.length > 120) return sendJson(response, 400, { error: "Поисковый запрос должен содержать от 2 до 120 символов." });
      const searchQuery = new URLSearchParams({ q: query }).toString();
      const ajaxSearchHeaders = {
        ...headers,
        Accept: "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Referer: SITE + "/",
        "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
      };
      const compatibilitySearchHeaders = {
        ...headers,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: SITE + "/",
        "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
      };
      const rankSearchPage = (html) => parseAnimeGoSearch(html)
        .map((item) => ({
          item,
          score: Math.max(...[item.title, ...(item.alternativeTitles || [])]
            .map((candidate) => animeGoSimilarity(query, candidate))),
        }))
        .filter((entry) => entry.score >= 0.24)
        .sort((a, b) => b.score - a.score);

      // /search/all is the current public search-form route. Keep /search/anime
      // as a compatibility fallback for older mirrors/templates.
      const routes = [
        { path: "/search/all", query: searchQuery + "&navbar=true", headers: ajaxSearchHeaders, mode: "ajax-json" },
        { path: "/search/anime", query: searchQuery, headers: compatibilitySearchHeaders, mode: "legacy-html" },
      ];
      const accepted = [];
      const attempts = [];
      for (const searchRoute of routes) {
        const target = SITE + searchRoute.path + "?" + searchRoute.query;
        logAnimeGoSearch("request", {
          method: "GET", url: target, query, mode: searchRoute.mode,
          headers: searchRoute.headers,
        });
        const page = await requestAnimeGoImpl(target, { headers: searchRoute.headers });
        let html = "";
        if (page.ok) {
          if (searchRoute.mode === "ajax-json") {
            try {
              const payload = typeof page.json === "function"
                ? await page.json()
                : JSON.parse(await page.text());
              if (payload?.status === "success" && typeof payload?.data?.content === "string") {
                html = payload.data.content;
              } else {
                logAnimeGoSearch("unexpected-json", {
                  route: searchRoute.path,
                  status: payload?.status ?? null,
                  hasContent: typeof payload?.data?.content === "string",
                });
              }
            } catch (error) {
              logAnimeGoSearch("json-parse-error", {
                route: searchRoute.path,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          } else {
            html = await page.text();
          }
        }
        const ranked = page.ok ? rankSearchPage(html) : [];
        const parsed = inspectAnimeGoSearchHtml(html);
        attempts.push({
          route: searchRoute.path, mode: searchRoute.mode, status: page.status, htmlLength: html.length,
          resultContainerCount: parsed.resultContainerCount,
          parsedResultCount: parsed.parsedResultCount,
          rankedCandidateCount: ranked.length,
          candidates: ranked.slice(0, 20).map(({ item, score }) => ({
            title: item.title, url: item.url, year: item.year ?? null,
            format: item.format ?? null, score: Number(score.toFixed(3)),
          })),
        });
        logAnimeGoSearch("response", {
          method: "GET", url: target, query, status: page.status,
          responseLength: html.length,
          resultContainerCount: parsed.resultContainerCount,
          parsedResultCount: parsed.parsedResultCount,
          rankedCandidateCount: ranked.length,
          resultTitles: parsed.resultTitles,
          candidates: attempts.at(-1).candidates,
          ...(ranked.length ? {} : {
            animeLinkCount: parsed.animeLinkCount,
            animeLinks: parsed.animeLinks,
            containerFragment: parsed.containerFragment,
          }),
        });
        if (page.ok) accepted.push(...ranked);
        if (ranked.some(({ score }) => score >= 0.9)) break;
        if (!page.ok && page.status !== 404) {
          logAnimeGoSearch("route-error", { route: searchRoute.path, status: page.status });
        }
      }
      const deduped = [...new Map(accepted.map(({ item }) => [item.externalId, item])).values()];
      return sendJson(response, 200, {
        items: deduped.slice(0, 20), page: 1, hasNextPage: false,
        ...(ANIMEGO_DEBUG ? { diagnostics: { query, attempts } } : {}),
      });
    }
    const episodeMatch = url.pathname.match(/^\/api\/animego\/episode\/(\d+)$/);
    if (episodeMatch) {
      // AnimeGO's initial player request returns the active episode's tracks.
      // Later episodes use the observed /player/{animeId}/continuation/{number} contract.
      const animeId = episodeMatch[1];
      const episodeNumber = Number(url.searchParams.get("episode") || "1");
      const episodeId = url.searchParams.get("episodeId") || "";
      if (!Number.isSafeInteger(episodeNumber) || episodeNumber < 1 ||
          (episodeId && !/^\d+$/.test(episodeId))) {
        return sendJson(response, 400, { error: "Некорректный номер или ID эпизода AnimeGO." });
      }
      const requestedReferer = url.searchParams.get("referer") || "";
      let referer = SITE + "/";
      if (requestedReferer) {
        try {
          const candidate = new URL(requestedReferer);
          if (candidate.protocol === "https:" && candidate.hostname === "animego.me" &&
              /^\/anime\/[\p{L}\p{N}-]+\/?$/u.test(candidate.pathname)) {
            referer = candidate.toString();
          }
        } catch { /* Fall back to the safe site root. */ }
      }
      const playerPath = episodeNumber > 1
        ? "/player/" + encodeURIComponent(animeId) + "/continuation/" + episodeNumber
        : "/player/" + encodeURIComponent(animeId);
      const player = await requestAnimeGoImpl(SITE + playerPath, {
        headers: {
          ...headers,
          Accept: "application/json",
          "X-Requested-With": "XMLHttpRequest",
          "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
          Referer: referer,
        },
      });
      if (!player.ok) throw new Error("AnimeGO player: HTTP " + player.status);
      const payload = typeof player.json === "function" ? await player.json() : JSON.parse(await player.text());
      const voices = parseAnimeGoVoices(payload, episodeId ? [episodeId] : []);
      return sendJson(response, 200, { voices });
    }
    const metadataMatch = url.pathname.match(/^\/api\/animego\/anime\/([^/]+)\/metadata$/);
    if (metadataMatch) {
      const slug = decodeURIComponent(metadataMatch[1]);
      if (!/^[\p{L}\p{N}-]+$/u.test(slug)) return sendJson(response, 400, { error: "Некорректный AnimeGO slug." });
      const cached = titleMetadataCache.get(slug);
      if (cached && Date.now() - cached.fetchedAt < TITLE_METADATA_CACHE_TTL_MS) {
        return sendJson(response, 200, cached.value);
      }
      const page = await requestAnimeGoImpl(SITE + "/anime/" + encodeURIComponent(slug), { headers });
      if (!page.ok) throw new Error("AnimeGO: HTTP " + page.status);
      const detail = parseAnimeGoDetail(await page.text(), SITE + "/anime/" + encodeURIComponent(slug));
      const value = { ...detail, seasons: [], voices: [] };
      titleMetadataCache.set(slug, { fetchedAt: Date.now(), value });
      return sendJson(response, 200, value);
    }
    const match = url.pathname.match(/^\/api\/animego\/anime\/([^/]+)$/);
    if (match) {
      const slug = decodeURIComponent(match[1]);
      if (!/^[\p{L}\p{N}-]+$/u.test(slug)) return sendJson(response, 400, { error: "Некорректный AnimeGO slug." });
      const page = await requestAnimeGoImpl(SITE + "/anime/" + encodeURIComponent(slug), { headers });
      if (!page.ok) throw new Error("AnimeGO: HTTP " + page.status);
      const detail = parseAnimeGoDetail(await page.text(), SITE + "/anime/" + encodeURIComponent(slug));
      // Player metadata is optional. Some titles are watch-page-only or have
      // temporarily unavailable player endpoints; keep the title card usable.
      let parsed = { episodes: [], voices: [] };
      try {
        const player = await requestAnimeGoImpl(SITE + "/player/" + encodeURIComponent(detail.externalId), {
          headers: { ...headers, Accept: "application/json", "X-Requested-With": "XMLHttpRequest", Referer: SITE + "/" },
        });
        if (player.ok) {
          const payload = typeof player.json === "function" ? await player.json() : JSON.parse(await player.text());
          parsed = parseAnimeGoPlayer(payload, detail.url);
        }
      } catch {
        // The original title page remains available even without an embedded player.
      }
      // AnimeGO films can expose player variants without an episode navigation bar.
      // Surface those variants as one synthetic "Фильм" item so the existing player UI can render them.
      const episodes = parsed.episodes.length
        ? parsed.episodes
        : parsed.voices.length
          ? [{
              externalId: detail.externalId,
              number: 1,
              title: "Фильм",
              url: detail.url,
              seasonNumber: 1,
              voiceTracks: parsed.voices,
            }]
          : [];
      return sendJson(response, 200, {
        ...detail,
        seasons: episodes.length ? [{ number: 1, title: "Основной сезон", episodes }] : [],
        voices: parsed.voices,
      });
    }
    if (url.pathname === "/api/animego/status") {
      return sendJson(response, 200, {
        catalogSearch: true,
        titleDetails: true,
        seasonsAndEpisodes: true,
        voiceTracks: true,
        accountConnection: false,
        listImport: false,
        watchProgressRead: "browser-extension",
        limitations: ["У AnimeGO не подтверждён официальный публичный API личного кабинета. Прогресс просмотра передаётся существующим расширением."],
      });
    }
    return sendJson(response, 404, { error: "Маршрут AnimeGO не найден." });
  } catch (error) {
    return sendJson(response, 502, { error: error instanceof Error ? error.message : "Не удалось получить данные AnimeGO." });
  }
}
