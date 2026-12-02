const API = "https://api.yani.tv";

function unwrap(payload) {
  return payload && typeof payload === "object" && "response" in payload ? payload.response : payload;
}

function safeMessage(payload, fallback) {
  return String(payload?.error_title || payload?.message || payload?.error || fallback);
}

function createApi(applicationToken, token) {
  if (!applicationToken) throw new Error("YUMMY_APPLICATION_TOKEN не настроен в .env.local.");
  return async function request(path, options = {}) {
    const response = await fetch(API + path, {
      method: options.method || "GET",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Application": applicationToken,
        Lang: "ru",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: options.signal || AbortSignal.timeout(15000),
    });
    const raw = await response.text();
    let payload;
    try { payload = raw ? JSON.parse(raw) : {}; }
    catch { payload = { message: raw.slice(0, 300) }; }
    if (!response.ok || payload?.error) {
      const error = new Error(safeMessage(payload, "YummyAnime API: HTTP " + response.status));
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  };
}

function extractListRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return null;
  for (const key of ["data", "items", "list", "animes", "anime", "results", "entries"]) {
    if (Array.isArray(payload[key])) return payload[key];
  }
  return null;
}

function objectKeys(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value).slice(0, 30) : [];
}

async function enrichAnimeRows(authApi, rows) {
  const cache = new Map();
  const ids = [...new Set(rows.map((row) => String(row?.anime_id ?? row?.animeId ?? row?.id ?? "")).filter((id) => /^\d+$/.test(id)))];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(4, ids.length) }, async () => {
    while (cursor < ids.length) {
      const id = ids[cursor++];
      try {
        const detail = unwrap(await authApi("/anime/" + encodeURIComponent(id)));
        if (detail && typeof detail === "object" && !Array.isArray(detail) &&
          (detail.anime_id !== undefined || typeof detail.title === "string")) cache.set(id, detail);
      } catch {
        // A detail endpoint outage must not prevent importing the user's list.
      }
    }
  });
  await Promise.all(workers);
  return rows.map((row) => {
    const id = String(row?.anime_id ?? row?.animeId ?? row?.id ?? "");
    const detail = cache.get(id);
    if (!detail) return row;
    return {
      ...row,
      anime: {
        ...detail,
        // The account-list row is authoritative for personal score and list state.
        user: row.user ?? detail.user,
      },
    };
  });
}

function requireId(value, label) {
  const id = String(value || "");
  if (!/^\d+$/.test(id)) throw Object.assign(new Error("Некорректный " + label + " ID."), { status: 400 });
  return id;
}

export async function handleYummyAnimeRequest(request, response, url, deps) {
  const { sendJson, readJson, readTokens, writeTokens } = deps;
  const method = request.method || "GET";
  const pathname = url.pathname;
  if (!pathname.startsWith("/api/yummyanime/")) return false;

  const applicationToken = process.env.YUMMY_APPLICATION_TOKEN || "";
  const tokens = await readTokens();
  const account = tokens.yummyanime || null;
  if (method === "GET" && pathname === "/api/yummyanime/status") {
    return sendJson(response, 200, {
      configured: Boolean(applicationToken),
      connected: Boolean(account?.accessToken),
      username: account?.username || null,
      userId: account?.userId || null,
      refreshedAt: account?.refreshedAt || null,
    });
  }

  if (method === "POST" && pathname === "/api/yummyanime/login") {
    if (!applicationToken) return sendJson(response, 400, { error: "Добавь YUMMY_APPLICATION_TOKEN в .env.local." });
    const body = await readJson(request, 8192);
    const login = String(body.login || "").trim();
    const password = String(body.password || "");
    const captcha = String(body.captcha || "").trim();
    if (!login || !password) return sendJson(response, 400, { error: "Укажи логин и пароль YummyAnime." });
    try {
      const loginApi = createApi(applicationToken, null);
      const payload = await loginApi("/profile/login", {
        method: "POST",
        body: { login, password, need_json: true, ...(captcha ? { captcha } : {}) },
      });
      const data = unwrap(payload) || {};
      const accessToken = String(data.token || data.access_token || "");
      if (accessToken.length < 16) throw new Error("YummyAnime не вернул корректный токен авторизации.");
      tokens.yummyanime = {
        accessToken,
        username: login,
        userId: Number(data.id || data.user_id) || null,
        refreshedAt: Date.now(),
      };
      await writeTokens(tokens);
      try {
        const profile = unwrap(await createApi(applicationToken, accessToken)("/profile"));
        if (profile && typeof profile === "object") {
          tokens.yummyanime.username = profile.nickname || profile.login || login;
          tokens.yummyanime.userId = Number(profile.id || profile.user_id) || tokens.yummyanime.userId;
          await writeTokens(tokens);
        }
      } catch {
        // Login is valid even if the optional profile refresh is temporarily unavailable.
      }
      return sendJson(response, 200, { ok: true, username: tokens.yummyanime.username });
    } catch (error) {
      if (error.status === 420) return sendJson(response, 420, {
        error: "YummyAnime требует подтверждение hCaptcha. Повтори вход с captcha response.",
        captchaRequired: true,
        siteKey: "b1847961-208e-4a90-9671-1e6bba9e0b36",
      });
      return sendJson(response, error.status || 502, { error: error.message });
    }
  }

  if (method === "POST" && pathname === "/api/yummyanime/logout") {
    if (account?.accessToken && applicationToken) {
      try { await createApi(applicationToken, account.accessToken)("/profile/logout", { method: "POST" }); } catch {}
    }
    delete tokens.yummyanime;
    await writeTokens(tokens);
    return sendJson(response, 200, { ok: true });
  }

  if (!applicationToken) return sendJson(response, 503, { error: "Добавь YUMMY_APPLICATION_TOKEN в .env.local." });
  const api = createApi(applicationToken, account?.accessToken || null);

  async function authorizedApi() {
    if (!tokens.yummyanime?.accessToken) throw Object.assign(new Error("Аккаунт YummyAnime не подключён."), { status: 401 });
    const current = tokens.yummyanime;
    if (Date.now() - Number(current.refreshedAt || 0) > 2 * 24 * 60 * 60 * 1000) {
      try {
        const refreshed = unwrap(await createApi(applicationToken, current.accessToken)("/profile/token"));
        const refreshedToken = String(refreshed?.token || refreshed?.access_token || "");
        if (refreshedToken.length >= 16) current.accessToken = refreshedToken;
        current.refreshedAt = Date.now();
        await writeTokens(tokens);
      } catch (error) {
        if (error.status === 401 || error.status === 403) {
          delete tokens.yummyanime;
          await writeTokens(tokens);
          throw Object.assign(new Error("Сессия YummyAnime истекла. Подключи аккаунт заново."), { status: 401 });
        }
        // Keep the existing token on temporary network/API errors.
      }
    }
    return createApi(applicationToken, current.accessToken);
  }

  if (method === "GET" && pathname === "/api/yummyanime/search") {
    const query = String(url.searchParams.get("q") || "").trim();
    if (query.length < 2 || query.length > 120) return sendJson(response, 400, { error: "Поисковый запрос должен содержать от 2 до 120 символов." });
    const limit = Math.max(1, Math.min(30, Number(url.searchParams.get("limit")) || 20));
    const offset = Math.max(0, Math.min(10000, Number(url.searchParams.get("offset")) || 0));
    try {
      return sendJson(response, 200, unwrap(await api("/search?" + new URLSearchParams({ q: query, limit: String(limit), offset: String(offset) }))));
    } catch (error) { return sendJson(response, error.status || 502, { error: error.message }); }
  }

  const detailMatch = pathname.match(/^\/api\/yummyanime\/anime\/([^/]+)$/);
  if (method === "GET" && detailMatch) {
    try {
      const id = encodeURIComponent(decodeURIComponent(detailMatch[1]));
      const detail = unwrap(await api("/anime/" + id));
      const numericId = requireId(detail?.anime_id || id, "аниме");
      // Video metadata is optional for catalog browsing. Preserve title details
      // and the official page link when a film has no player or the video API stalls.
      let videos = [];
      try {
        videos = unwrap(await api("/anime/" + numericId + "/videos"));
      } catch {
        videos = [];
      }
      return sendJson(response, 200, { detail, videos });
    } catch (error) { return sendJson(response, error.status || 502, { error: error.message }); }
  }

  if (method === "GET" && pathname === "/api/yummyanime/profile") {
    try {
      const authApi = await authorizedApi();
      const profile = unwrap(await authApi("/profile"));
      return sendJson(response, 200, profile);
    } catch (error) { return sendJson(response, error.status || 502, { error: error.message }); }
  }

  if (method === "GET" && pathname === "/api/yummyanime/lists") {
    try {
      const authApi = await authorizedApi();
      const profile = unwrap(await authApi("/profile"));
      const userId = requireId(profile?.id || profile?.user_id || tokens.yummyanime?.userId, "пользователя");
      // The documented endpoint returns the user's anime rows directly. Each row
      // carries its personal list status under user.list.list.
      const payload = unwrap(await authApi("/users/" + userId + "/lists"));
      const sourceRows = extractListRows(payload);
      if (!sourceRows) throw new Error("YummyAnime вернул список пользователя в неожиданном формате.");
      const isAnimeRow = (row) => {
        if (!row || typeof row !== "object") return false;
        const anime = row.anime && typeof row.anime === "object" ? row.anime : row;
        return (anime.anime_id !== undefined || anime.id !== undefined || row.anime_url) &&
          typeof anime.title === "string";
      };
      // API deployments may return flat anime rows or a wrapper with nested anime.
      // Normalize both before enrichment so anime IDs are not mistaken for list IDs.
      const animeRows = sourceRows.filter(isAnimeRow).map((row) => {
        const anime = row.anime && typeof row.anime === "object" ? row.anime : row;
        return {
          ...row,
          anime_id: row.anime_id ?? row.animeId ?? anime.anime_id ?? anime.id,
          title: row.title ?? anime.title,
          user: row.user ?? anime.user,
        };
      });
      if (animeRows.length) {
        const enrichedRows = await enrichAnimeRows(authApi, animeRows);
        const statusLists = new Map();
        const entries = enrichedRows.map((row) => {
          const user = row.user && typeof row.user === "object" ? row.user : {};
          const userList = user.list && typeof user.list === "object" ? user.list : {};
          const status = userList.list && typeof userList.list === "object" ? userList.list : {};
          const listId = status.id;
          const listName = String(status.title || "");
          if (listId !== undefined && listId !== null && listName) {
            const key = String(listId);
            const current = statusLists.get(key) || { id: listId, name: listName, title: listName, href: status.href || "" };
            current.rowCount = (current.rowCount || 0) + 1;
            statusLists.set(key, current);
          }
          return {
            ...row,
            list_id: listId ?? null,
            list_name: listName,
            favorite: typeof userList.is_fav === "boolean" ? userList.is_fav : undefined,
            score: row.score ?? user.rating ?? null,
          };
        });
        const lists = [...statusLists.values()];
        const diagnosticsLists = lists.map((list) => ({
          listId: Number.isSafeInteger(Number(list.id)) ? Number(list.id) : null,
          label: list.name,
          rowCount: list.rowCount,
        }));
        return sendJson(response, 200, {
          profile, lists, entries, count: entries.length,
          diagnostics: {
            definitionsCount: lists.length,
            fetchedRows: entries.length,
            lists: diagnosticsLists,
            definitionsKeys: objectKeys(sourceRows[0]),
            definitionsPayloadKeys: objectKeys(payload),
            firstUserKeys: objectKeys(sourceRows[0]?.user),
            firstUserListKeys: objectKeys(sourceRows[0]?.user?.list),
            firstStatusKeys: objectKeys(sourceRows[0]?.user?.list?.list),
          },
        });
      }

      // Compatibility fallback for API variants that expose list definitions
      // and require a second request for each numeric list ID.
      const rows = [];
      const diagnostics = [];
      for (const definition of sourceRows) {
        const rawId = definition?.id ?? definition?.list_id ?? definition?.listId;
        const listId = Number(rawId);
        if (!Number.isSafeInteger(listId) || listId < 0) {
          diagnostics.push({ listId: null, label: String(definition?.name || definition?.title || definition?.label || ""), skipped: "non-numeric-list-id", definitionKeys: objectKeys(definition), rowCount: 0 });
          continue;
        }
        const pagePayload = unwrap(await authApi("/users/" + userId + "/lists/" + encodeURIComponent(String(rawId))));
        const pageRows = extractListRows(pagePayload);
        if (!pageRows) {
          diagnostics.push({ listId, label: String(definition?.name || definition?.title || definition?.label || ""), skipped: "unexpected-list-response", definitionKeys: objectKeys(definition), responseKeys: objectKeys(pagePayload), rowCount: 0 });
          continue;
        }
        const listName = String(definition?.name || definition?.title || definition?.label || definition?.status_name || definition?.slug || "");
        diagnostics.push({ listId, label: listName, rowCount: pageRows.length, firstRowKeys: objectKeys(pageRows[0]) });
        rows.push(...pageRows.map((row) => ({
          ...row,
          anime_id: row?.anime_id ?? row?.animeId ?? row?.anime?.anime_id ?? row?.anime?.id,
          list_id: row?.list_id ?? row?.listId ?? row?.list?.id ?? listId,
          ...(listName && !row?.list_name ? { list_name: listName } : {}),
        })));
      }
      const enrichedRows = await enrichAnimeRows(authApi, rows);
      return sendJson(response, 200, {
        profile, lists: sourceRows, entries: enrichedRows, count: enrichedRows.length,
        diagnostics: { definitionsCount: sourceRows.length, fetchedRows: enrichedRows.length, lists: diagnostics,
          definitionsKeys: objectKeys(sourceRows[0]), definitionsPayloadKeys: objectKeys(payload) },
      });
    } catch (error) { return sendJson(response, error.status || 502, { error: error.message }); }
  }

  if (method === "GET" && pathname === "/api/yummyanime/progress/diagnostics") {
    try {
      const authApi = await authorizedApi();
      const animeIdParam = url.searchParams.get("animeId");
      const animeId = animeIdParam ? requireId(animeIdParam, "аниме") : null;
      const [rawHistory, profile, rawVideos] = await Promise.all([
        authApi("/video/watch-history"),
        authApi("/profile"),
        animeId ? authApi("/anime/" + animeId + "/videos").catch((error) => ({ __diagnosticError: error.message })) : Promise.resolve(null),
      ]);
      const history = unwrap(rawHistory);
      const rows = Array.isArray(history) ? history : extractListRows(history);
      if (!rows) {
        return sendJson(response, 200, {
          ok: false, stage: "history-shape",
          payloadType: Array.isArray(history) ? "array" : typeof history,
          payloadKeys: objectKeys(history),
          message: "История не является массивом и не содержит известной обёртки.",
        });
      }
      const keyCounts = {};
      const nestedKeys = {};
      const candidateFields = [
        "anime_id", "animeId", "id", "video_id", "videoId",
        "episode", "episode_number", "episodeNumber", "number", "index",
        "season", "season_number", "seasonNumber", "watched_at",
        "created_at", "updated_at", "date", "time", "end_time", "duration",
      ];
      const candidateSamples = {};
      let rowsWithAnimeId = 0;
      let rowsWithVideoId = 0;
      let rowsWithEpisodeCandidate = 0;
      let rowsWithNestedVideo = 0;
      let rowsWithNestedAnime = 0;
      const sampleRows = rows.map((value, index) => {
        const row = value && typeof value === "object" && !Array.isArray(value) ? value : {};
        const video = row.video && typeof row.video === "object" ? row.video : {};
        const anime = row.anime && typeof row.anime === "object" ? row.anime : {};
        for (const key of Object.keys(row)) keyCounts[key] = (keyCounts[key] || 0) + 1;
        nestedKeys.video = nestedKeys.video || {};
        nestedKeys.anime = nestedKeys.anime || {};
        for (const key of Object.keys(video)) nestedKeys.video[key] = (nestedKeys.video[key] || 0) + 1;
        for (const key of Object.keys(anime)) nestedKeys.anime[key] = (nestedKeys.anime[key] || 0) + 1;
        const hasAnimeId = row.anime_id != null || row.animeId != null || anime.anime_id != null || anime.id != null;
        const hasVideoId = row.video_id != null || row.videoId != null || row.id != null || video.video_id != null || video.id != null;
        const hasEpisode = candidateFields.some((key) => /episode|number|index/i.test(key) && (row[key] != null || video[key] != null));
        if (hasAnimeId) rowsWithAnimeId++;
        if (hasVideoId) rowsWithVideoId++;
        if (hasEpisode) rowsWithEpisodeCandidate++;
        if (Object.keys(video).length) rowsWithNestedVideo++;
        if (Object.keys(anime).length) rowsWithNestedAnime++;
        const safeValues = {};
        for (const key of candidateFields) {
          const valueAtKey = row[key] ?? video[key] ?? anime[key];
          if (valueAtKey !== undefined && valueAtKey !== null) {
            const rendered = typeof valueAtKey === "string" || typeof valueAtKey === "number" || typeof valueAtKey === "boolean"
              ? String(valueAtKey).slice(0, 80)
              : Array.isArray(valueAtKey) ? "[array:" + valueAtKey.length + "]" : "[object]";
            safeValues[key] = rendered;
            candidateSamples[key] = (candidateSamples[key] || 0) + 1;
          }
        }
        return { index, rowKeys: objectKeys(row), videoKeys: objectKeys(video), animeKeys: objectKeys(anime), candidateValues: safeValues };
      });
      const videoPayload = rawVideos === null ? null : unwrap(rawVideos);
      const catalogVideos = videoPayload === null ? null : (Array.isArray(videoPayload) ? videoPayload : extractListRows(videoPayload));
      const catalogVideoRows = Array.isArray(catalogVideos) ? catalogVideos : [];
      const catalogVideoIds = new Set(catalogVideoRows.map((row) => String(row?.video_id ?? row?.videoId ?? row?.id ?? "")).filter((id) => /^\d+$/.test(id)));
      const watchedVideoIds = new Set(rows.map((row) => {
        const video = row && typeof row === "object" ? row.video || {} : {};
        return String(row?.video_id ?? row?.videoId ?? video.video_id ?? video.id ?? "");
      }).filter((id) => /^\d+$/.test(id)));
      const matchedVideoIds = [...catalogVideoIds].filter((id) => watchedVideoIds.has(id));
      const catalogEpisodeKeys = new Set(catalogVideoRows.map((row) => {
        const season = Number(row?.season) || 1;
        const episode = row?.number ?? row?.index ?? row?.episode;
        return episode == null ? "" : season + ":" + String(episode);
      }).filter(Boolean));
      const matchedEpisodeKeys = new Set(catalogVideoRows.filter((row) => {
        const id = String(row?.video_id ?? row?.videoId ?? row?.id ?? "");
        return watchedVideoIds.has(id);
      }).map((row) => (Number(row?.season) || 1) + ":" + String(row?.number ?? row?.index ?? row?.episode ?? "")));
      const catalogDiagnostics = animeId ? {
        animeId,
        fetchError: videoPayload?.__diagnosticError || null,
        totalVideoRows: catalogVideoRows.length,
        uniqueVideoIds: catalogVideoIds.size,
        uniqueEpisodeKeys: catalogEpisodeKeys.size,
        videoRowsWithId: catalogVideoRows.filter((row) => /^\d+$/.test(String(row?.video_id ?? row?.videoId ?? row?.id ?? ""))).length,
        videoRowsWithEpisode: catalogVideoRows.filter((row) => row?.number != null || row?.index != null || row?.episode != null).length,
        videoRowsWithSeason: catalogVideoRows.filter((row) => row?.season != null).length,
        topLevelKeys: objectKeys(catalogVideoRows[0]),
        nestedDataKeys: objectKeys(catalogVideoRows[0]?.data),
        sampleRows: catalogVideoRows.slice(0, 8).map((row, index) => ({
          index, keys: objectKeys(row), dataKeys: objectKeys(row?.data),
          videoId: row?.video_id ?? row?.videoId ?? row?.id ?? null,
          episode: row?.number ?? row?.index ?? row?.episode ?? null,
          season: row?.season ?? null,
        })),
        historyVideoIdsMatched: matchedVideoIds.length,
        historyEpisodesMatched: matchedEpisodeKeys.size,
      } : null;
      const report = {
        ok: true,
        generatedAt: new Date().toISOString(),
        account: { userId: Number(unwrap(profile)?.id || unwrap(profile)?.user_id) || null },
        catalog: catalogDiagnostics,
        history: {
          payloadType: Array.isArray(history) ? "array" : typeof history,
          payloadKeys: objectKeys(history),
          totalRows: rows.length,
          rowsWithAnimeId, rowsWithVideoId, rowsWithEpisodeCandidate,
          rowsWithNestedVideo, rowsWithNestedAnime,
          topLevelKeyCounts: keyCounts,
          nestedKeyCounts: nestedKeys,
          candidateFieldCounts: candidateSamples,
          samples: sampleRows.slice(0, 8),
        },
        parserExpectations: {
          animeId: ["anime_id", "animeId", "anime.anime_id", "anime.id"],
          videoId: ["video_id", "videoId", "video.video_id", "video.id"],
          episode: ["episode", "number", "video.number", "video.episode"],
          season: ["season", "video.season"],
        },
      };
      console.info("[YummyAnime progress diagnostics]", JSON.stringify({
        totalRows: rows.length, rowsWithAnimeId, rowsWithVideoId, rowsWithEpisodeCandidate,
        rowsWithNestedVideo, rowsWithNestedAnime, topLevelKeys: Object.keys(keyCounts),
        nestedVideoKeys: Object.keys(nestedKeys.video), nestedAnimeKeys: Object.keys(nestedKeys.anime),
      }));
      return sendJson(response, 200, report);
    } catch (error) { return sendJson(response, error.status || 502, { error: error.message, stage: "fetch-history-diagnostics" }); }
  }

  if (method === "GET" && pathname === "/api/yummyanime/history") {
    try {
      const authApi = await authorizedApi();
      // The official Swagger contract documents GET /video/watch-history without
      // pagination parameters. Request the endpoint as-is; slice locally so an
      // undocumented query string cannot make the upstream API reject the call.
      const rawHistory = unwrap(await authApi("/video/watch-history"));
      const history = Array.isArray(rawHistory)
        ? rawHistory
        : extractListRows(rawHistory);
      if (!history) {
        throw new Error("YummyAnime вернул историю просмотра в неожиданном формате.");
      }
      const limit = Math.max(1, Math.min(100000, Number(url.searchParams.get("limit")) || 100000));
      const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
      const entries = history.slice(offset, offset + limit);
      return sendJson(response, 200, { entries, count: history.length, limit, offset });
    } catch (error) { return sendJson(response, error.status || 502, { error: error.message }); }
  }

  if (method === "POST" && pathname === "/api/yummyanime/list") {
    try {
      const authApi = await authorizedApi();
      const body = await readJson(request);
      const animeId = requireId(body.animeId, "аниме");
      const listId = Number(body.listId);
      if (![0, 1, 2, 3, 5].includes(listId)) return sendJson(response, 400, { error: "Недопустимый список YummyAnime." });
      const result = unwrap(await authApi("/anime/" + animeId + "/list", { method: "PUT", body: { list: listId } }));
      return sendJson(response, 200, { ok: true, result });
    } catch (error) { return sendJson(response, error.status || 502, { error: error.message }); }
  }

  if (method === "POST" && pathname === "/api/yummyanime/favorite") {
    try {
      const authApi = await authorizedApi();
      const body = await readJson(request);
      const animeId = requireId(body.animeId, "аниме");
      if (typeof body.favorite !== "boolean") return sendJson(response, 400, { error: "Укажи булево значение favorite." });
      const result = unwrap(await authApi("/anime/" + animeId + "/list/fav", {
        method: body.favorite ? "PUT" : "DELETE",
      }));
      return sendJson(response, 200, { ok: true, result });
    } catch (error) { return sendJson(response, error.status || 502, { error: error.message }); }
  }

  if (method === "POST" && pathname === "/api/yummyanime/rating") {
    try {
      const authApi = await authorizedApi();
      const body = await readJson(request);
      const animeId = requireId(body.animeId, "аниме");
      const rating = body.rating;
      if (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 10)) {
        return sendJson(response, 400, { error: "Оценка YummyAnime должна быть целым числом от 1 до 10 или null для удаления." });
      }
      const result = unwrap(await authApi("/anime/" + animeId + "/rate", rating === null
        ? { method: "DELETE" }
        : { method: "PUT", body: { rate: rating } }));
      return sendJson(response, 200, { ok: true, result });
    } catch (error) { return sendJson(response, error.status || 502, { error: error.message }); }
  }

  if (method === "POST" && pathname === "/api/yummyanime/progress") {
    try {
      const authApi = await authorizedApi();
      const body = await readJson(request);
      const videoId = requireId(body.videoId, "видео");
      // Swagger defines PUT /video/{id} as a watched mark. It does not accept
      // playback-position payloads; the video ID is the complete operation.
      const result = unwrap(await authApi("/video/" + videoId, { method: "PUT" }));
      return sendJson(response, 200, { ok: true, videoId, result });
    } catch (error) { return sendJson(response, error.status || 502, { error: error.message }); }
  }

  if (method === "POST" && pathname === "/api/yummyanime/progress/remove") {
    try {
      const authApi = await authorizedApi();
      const body = await readJson(request);
      const videoId = requireId(body.videoId, "видео");
      const result = unwrap(await authApi("/video/" + videoId, { method: "DELETE" }));
      return sendJson(response, 200, { ok: true, videoId, result });
    } catch (error) { return sendJson(response, error.status || 502, { error: error.message }); }
  }

  if (method === "POST" && pathname === "/api/yummyanime/progress/sync") {
    try {
      const authApi = await authorizedApi();
      const body = await readJson(request);
      const animeId = requireId(body.animeId, "аниме");
      const targetProgress = Number(body.targetProgress);
      if (!Number.isSafeInteger(targetProgress) || targetProgress < 0) {
        return sendJson(response, 400, { error: "Целевой прогресс должен быть целым неотрицательным числом." });
      }

      const videoPayload = unwrap(await authApi("/anime/" + animeId + "/videos"));
      const videoRows = Array.isArray(videoPayload) ? videoPayload : extractListRows(videoPayload);
      if (!videoRows) throw new Error("YummyAnime вернул список видео в неожиданном формате.");
      const videos = videoRows.flatMap((row) => {
        const nested = row?.video && typeof row.video === "object" ? row.video : row;
        const id = String(nested?.video_id ?? nested?.id ?? "");
        const episode = Number(String(nested?.number ?? nested?.episode ?? "").match(/\d+(?:\.\d+)?/)?.[0]);
        const season = Number(nested?.season ?? nested?.season_number ?? 1) || 1;
        if (!/^\d+$/.test(id) || !Number.isFinite(episode) || episode <= 0) return [];
        const data = nested?.data && typeof nested.data === "object" ? nested.data : {};
        const voice = String(data.dubbing ?? data.translation ?? data.voice ?? data.title ?? "").trim();
        return [{ id, episode, season, key: season + ":" + episode, voice }];
      });
      if (!videos.length) throw new Error("Для этого тайтла не найдены видео с корректными ID и номерами серий.");

      const episodeOrder = [...new Map(videos.map((video) => [video.key, { key: video.key, episode: video.episode, season: video.season }])).values()]
        .sort((a, b) => a.season - b.season || a.episode - b.episode);
      if (targetProgress > episodeOrder.length) {
        return sendJson(response, 400, { error: "Целевой прогресс превышает число доступных уникальных серий (" + episodeOrder.length + ")." });
      }
      const positionByKey = new Map(episodeOrder.map((episode, index) => [episode.key, index + 1]));
      const readHistory = async () => {
        const raw = unwrap(await authApi("/video/watch-history"));
        const rows = Array.isArray(raw) ? raw : extractListRows(raw);
        if (!rows) throw new Error("Не удалось проверить историю просмотра YummyAnime.");
        return rows;
      };
      const historyVideoId = (row) => String(row?.video_id ?? row?.videoId ?? row?.video?.video_id ?? row?.video?.id ?? "");
      const historyAnimeId = (row) => String(row?.anime_id ?? row?.animeId ?? row?.anime?.anime_id ?? row?.anime?.id ?? "");
      const historyEpisode = (row) => {
        const value = row?.episode ?? row?.ep_title ?? row?.episode_number ?? row?.episodeNumber ?? row?.number ?? row?.video?.number ?? row?.video?.episode;
        const match = String(value ?? "").match(/\d+(?:\.\d+)?/);
        return match ? Number(match[0]) : null;
      };
      const historySeason = (row) => Number(row?.season ?? row?.season_number ?? row?.video?.season ?? 1) || 1;
      const episodeKeysFromHistory = (rows) => new Set(videos.filter((video) =>
        rows.some((row) => historyAnimeId(row) === animeId && historyEpisode(row) === video.episode &&
          historySeason(row) === video.season)
      ).map((video) => video.key));
      const initialHistory = await readHistory();
      const watchedIds = new Set(initialHistory.map(historyVideoId).filter((id) => /^\d+$/.test(id)));
      const watchedEpisodes = new Set(videos.filter((video) => watchedIds.has(video.id)).map((video) => video.key));
      // YummyAnime watch-history commonly exposes anime_id + ep_title but no video_id.
      // Resolve those rows against the selected title's catalog instead of treating them as zero.
      for (const key of episodeKeysFromHistory(initialHistory)) watchedEpisodes.add(key);
      const currentProgress = watchedEpisodes.size;
      const actions = [];

      // Target progress is a count of unique episodes in season/episode order,
      // not the literal episode number. This supports specials and multi-season titles.
      const episodesToRemove = new Set([...watchedEpisodes].filter((key) =>
        (positionByKey.get(key) ?? 0) > targetProgress
      ));
      const removals = videos.filter((video) => episodesToRemove.has(video.key) && watchedIds.has(video.id));
      if (episodesToRemove.size && removals.length === 0 && targetProgress < currentProgress) {
        throw new Error("История YummyAnime не содержит video_id для уже просмотренных серий. Уменьшение прогресса остановлено без изменений, чтобы не удалить лишние отметки.");
      }
      for (const video of removals) {
        await authApi("/video/" + video.id, { method: "DELETE" });
        watchedIds.delete(video.id);
        actions.push({ action: "unwatched", episode: video.episode, season: video.season, videoId: video.id });
      }

      const keptVoice = videos.find((video) => watchedIds.has(video.id))?.voice;
      const remainingWatchedEpisodes = new Set([...watchedEpisodes].filter((key) => (positionByKey.get(key) ?? 0) <= targetProgress));
      const candidates = videos.filter((video) => (positionByKey.get(video.key) ?? 0) <= targetProgress && !remainingWatchedEpisodes.has(video.key))
        .sort((a, b) => (positionByKey.get(a.key) ?? 0) - (positionByKey.get(b.key) ?? 0) || Number(Boolean(keptVoice && b.voice === keptVoice)) - Number(Boolean(keptVoice && a.voice === keptVoice)) || a.voice.localeCompare(b.voice));
      const selected = new Map();
      for (const video of candidates) if (!selected.has(video.key)) selected.set(video.key, video);
      for (const episode of episodeOrder.slice(0, targetProgress)) {
        if (remainingWatchedEpisodes.has(episode.key)) continue;
        const video = selected.get(episode.key);
        if (!video) throw new Error("Не найдено видео для серии " + episode.episode + " (сезон " + episode.season + "). Прогресс не был полностью записан.");
        await authApi("/video/" + video.id, { method: "PUT" });
        actions.push({ action: "watched", episode: video.episode, season: video.season, videoId: video.id });
        remainingWatchedEpisodes.add(episode.key);
      }

      const verifiedHistory = await readHistory();
      const verifiedIds = new Set(verifiedHistory.map(historyVideoId).filter((id) => /^\d+$/.test(id)));
      const verifiedEpisodes = new Set(videos.filter((video) => verifiedIds.has(video.id)).map((video) => video.key));
      for (const key of episodeKeysFromHistory(verifiedHistory)) verifiedEpisodes.add(key);
      const verifiedProgress = verifiedEpisodes.size;
      if (verifiedProgress !== targetProgress) {
        throw new Error("YummyAnime принял запрос, но проверка истории показала прогресс " + verifiedProgress + " вместо " + targetProgress + ". Проверь аккаунт перед повторной синхронизацией.");
      }
      return sendJson(response, 200, { ok: true, animeId, previousProgress: currentProgress, progress: verifiedProgress, actions });
    } catch (error) { return sendJson(response, error.status || 502, { error: error.message }); }
  }

  return sendJson(response, 404, { error: "Маршрут YummyAnime не найден." });
}
