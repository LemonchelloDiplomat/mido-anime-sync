import { useEffect, useMemo, useState } from "react";
import { Grid2X2, LayoutGrid, List, LoaderCircle, Play, Plus, Search, SlidersHorizontal, Star, X } from "lucide-react";
import type { AnimeIdentity } from "../core/types.js";
import { browseAniListAnime, type AniListBrowseFilters } from "../services/anilist.js";
import { AnimeGoCatalogProvider } from "../services/animego.js";
import { getYummyAnimeTitle, searchYummyAnime } from "../services/yummyanime-api.js";
import { getPlaybackProviderPreference, type PlaybackProviderPreference } from "../services/catalog-preferences.js";
import type { StreamingSearchResult, StreamingTitleDetails, StreamingVoice } from "../services/streaming-provider.js";
import { normalizeCatalogQuery, type AppLocale } from "../i18n.js";

type Props = { query?: string; onImport: (anime: AnimeIdentity) => Promise<void>; locale?: AppLocale };
type GridMode = "compact" | "standard" | "detailed";
type Provider = "animego" | "yummyanime";
type Sort = NonNullable<AniListBrowseFilters["sort"]>;
type Player = { url: string; provider: Provider; episode: number; voice: string };
const animeGo = new AnimeGoCatalogProvider();
const GRID_KEY = "mido.catalog.grid-mode";
const PAGE_SIZE = 24;
const GENRES = [["Action","Экшен"],["Adventure","Приключения"],["Comedy","Комедия"],["Drama","Драма"],["Fantasy","Фэнтези"],["Horror","Ужасы"],["Mystery","Детектив"],["Psychological","Психология"],["Romance","Романтика"],["Sci-Fi","Фантастика"],["Slice of Life","Повседневность"],["Sports","Спорт"],["Supernatural","Сверхъестественное"],["Thriller","Триллер"]] as const;
const FORMATS = [["","Все типы"],["TV","Сериал"],["MOVIE","Фильм"],["OVA","OVA"],["ONA","ONA"],["SPECIAL","Спешл"]] as const;
const STATUSES = [["","Любой статус"],["RELEASING","Онгоинг"],["FINISHED","Вышел"],["NOT_YET_RELEASED","Анонс"]] as const;
const SORTS: Array<[Sort,string]> = [["POPULARITY_DESC","Популярность"],["SCORE_DESC","Рейтинг"],["START_DATE_DESC","Дата выхода"],["TRENDING_DESC","Тренды"]];
const providerName: Record<Provider,string> = { animego:"AnimeGO", yummyanime:"YummyAnime" };

function readGrid(): GridMode {
  try { const value=window.localStorage.getItem(GRID_KEY); return value==="compact"||value==="detailed"?value:"standard"; }
  catch { return "standard"; }
}
function titleOf(a: AnimeIdentity) { return a.titles.russian||a.titles.english||a.titles.romaji||a.titles.native||a.titles.synonyms[0]||"Без названия"; }
function subtitleOf(a: AnimeIdentity) { return a.titles.romaji||a.titles.native||a.titles.english||""; }
function formatOf(a: AnimeIdentity) { return ({TV:"Сериал",TV_SHORT:"Короткий сериал",MOVIE:"Фильм",OVA:"OVA",ONA:"ONA",SPECIAL:"Спешл"} as Record<string,string>)[a.format??""]??"Аниме"; }
function releaseStatusOf(a: AnimeIdentity) { return a.releaseStatus==="ONGOING"?"Онгоинг":a.releaseStatus==="RELEASED"?"Вышел":a.releaseStatus==="ANNOUNCED"?"Анонс":null; }
function normalizeTitle(value: string) { return normalizeCatalogQuery(value).replace(/[^\p{L}\p{N}]+/gu,""); }
function namesOf(a: AnimeIdentity) { return [a.titles.russian,a.titles.english,a.titles.romaji,a.titles.native,...a.titles.synonyms].filter((v):v is string=>Boolean(v?.trim())); }

async function loadProviderDetails(provider: Provider, anime: AnimeIdentity, signal: AbortSignal): Promise<StreamingTitleDetails|null> {
  const knownId=provider==="animego"?anime.externalIds.animego:anime.externalIds.yummyanime;
  if(knownId) {
    try { return provider==="animego"?await animeGo.getTitle(knownId,signal):await getYummyAnimeTitle(knownId,signal); }
    catch { /* A stale alias must not block a title lookup or another provider. */ }
  }
  const names=namesOf(anime), expected=new Set(names.map(normalizeTitle));
  for(const name of names.slice(0,3)) {
    if(name.length<2) continue;
    const result:StreamingSearchResult=provider==="animego"
      ? await animeGo.search({query:name,page:1,signal})
      : await searchYummyAnime(name,1,signal);
    const match=result.items.find(item=>[item.title,...item.alternativeTitles].some(value=>expected.has(normalizeTitle(value))));
    if(match) return provider==="animego"?await animeGo.getTitle(match.externalId,signal):await getYummyAnimeTitle(match.externalId,signal);
  }
  return null;
}

async function findEpisode(anime:AnimeIdentity,preferred:PlaybackProviderPreference,episodeNumber:number,excluded:Provider[]=[]){
  const order:Provider[]=preferred==="yummyanime"?["yummyanime","animego"]:["animego","yummyanime"];
  for(const provider of order) {
    if(excluded.includes(provider)) continue;
    const controller=new AbortController(), timeout=AbortSignal.timeout(18000), signal=AbortSignal.any([controller.signal,timeout]);
    try {
      const details=await loadProviderDetails(provider,anime,signal);
      if(!details) continue;
      const episode=details.seasons.flatMap(season=>season.episodes).find(item=>item.number===episodeNumber);
      if(!episode) continue;
      let voices=episode.voiceTracks??[];
      if(!voices.length&&provider==="animego") voices=await animeGo.getEpisodeVoices(episode.externalId,signal);
      if(!voices.length) voices=details.voices.filter(v=>!v.episodeIds?.length||v.episodeIds.includes(episode.externalId));
      if(voices.some(v=>v.playerUrl)) return {provider,voices};
    } catch { /* Provider failure is isolated; try the next source. */ }
    finally { controller.abort(); }
  }
  return null;
}

export function StreamingCatalogPanel({query:initialQuery="",onImport,locale="ru"}:Props) {
  const [query,setQuery]=useState(initialQuery);
  const [grid,setGrid]=useState<GridMode>(readGrid);
  const [filtersOpen,setFiltersOpen]=useState(true);
  const [genres,setGenres]=useState<string[]>([]);
  const [format,setFormat]=useState<AniListBrowseFilters["format"]>();
  const [status,setStatus]=useState<AniListBrowseFilters["status"]>();
  const [year,setYear]=useState("");
  const [sort,setSort]=useState<Sort>("POPULARITY_DESC");
  const [items,setItems]=useState<AnimeIdentity[]>([]);
  const [page,setPage]=useState(1);
  const [hasNext,setHasNext]=useState(false);
  const [total,setTotal]=useState(0);
  const [loading,setLoading]=useState(true);
  const [moreLoading,setMoreLoading]=useState(false);
  const [error,setError]=useState("");
  const [selected,setSelected]=useState<AnimeIdentity|null>(null);
  const [adding,setAdding]=useState(false);
  const [actionMessage,setActionMessage]=useState("");
  const [episodeBusy,setEpisodeBusy]=useState<number|null>(null);
  const [episodeError,setEpisodeError]=useState("");
  const [playerMessage,setPlayerMessage]=useState("");
  const [player,setPlayer]=useState<Player|null>(null);
  const [playerLoaded,setPlayerLoaded]=useState(false);
  const [fallbackBusy,setFallbackBusy]=useState(false);
  const [preferred,setPreferred]=useState<PlaybackProviderPreference>(getPlaybackProviderPreference);

  useEffect(()=>{if(!player||playerLoaded)return;const timer=window.setTimeout(()=>{void retryFallback();},14000);return()=>window.clearTimeout(timer);},[player,playerLoaded]);

  const filters=useMemo<AniListBrowseFilters>(()=>({...(query.trim()?{query:query.trim()}:{}),perPage:PAGE_SIZE,genres,...(format?{format}:{}),...(status?{status}:{}),...(year?{year:Number(year)}:{}),sort}),[query,genres,format,status,year,sort]);

  useEffect(()=>{
    let active=true; const controller=new AbortController(); setLoading(true); setError(""); setPage(1);
    const timer=window.setTimeout(()=>{void browseAniListAnime({...filters,page:1},controller.signal).then(result=>{
      if(!active)return;setItems(result.items);setHasNext(result.hasNextPage);setTotal(result.total);
    }).catch(reason=>{if(!active||(reason instanceof Error&&reason.name==="AbortError"))return;setItems([]);setHasNext(false);setError(reason instanceof Error?reason.message:"Не удалось загрузить каталог.");}).finally(()=>{if(active)setLoading(false);});},query.trim()?280:0);
    return()=>{active=false;controller.abort();window.clearTimeout(timer);};
  },[filters]);

  useEffect(()=>{try{window.localStorage.setItem(GRID_KEY,grid);}catch{/* optional preference */}},[grid]);

  async function loadMore(){
    if(moreLoading||!hasNext)return;setMoreLoading(true);setError("");
    try{const next=page+1;const result=await browseAniListAnime({...filters,page:next});setItems(current=>[...current,...result.items.filter(item=>!current.some(old=>old.id===item.id))]);setPage(next);setHasNext(result.hasNextPage);setTotal(result.total);}
    catch(reason){setError(reason instanceof Error?reason.message:"Не удалось загрузить следующую страницу.");}
    finally{setMoreLoading(false);}
  }
  async function addSelected(){
    if(!selected||adding)return;setAdding(true);setActionMessage("");
    try{await onImport(selected);setActionMessage("Добавлено в библиотеку");}
    catch(reason){setActionMessage(reason instanceof Error?reason.message:"Не удалось добавить аниме.");}
    finally{setAdding(false);}
  }
  async function playEpisode(number:number,excluded:Provider[]=[]){
    if(!selected||episodeBusy!==null)return;setEpisodeBusy(number);setEpisodeError("");setPlayerMessage("");
    try{
      const result=await findEpisode(selected,preferred,number,excluded);
      const voice=result?.voices.find(v=>v.playerUrl);
      if(!result||!voice?.playerUrl){setEpisodeError("Плеер или серия не найдены в доступных источниках.");return;}
      setPlayerLoaded(false);setPlayer({url:voice.playerUrl,provider:result.provider,episode:number,voice:voice.name});
      setPlayerMessage((preferred===result.provider?"Источник просмотра: ":"Приоритетный источник недоступен. Автоматически выбран: ")+providerName[result.provider]+".");
    }catch(reason){setEpisodeError(reason instanceof Error?reason.message:"Не удалось найти плеер.");}
    finally{setEpisodeBusy(null);}
  }
  async function retryFallback(){
    if(!player||fallbackBusy)return;setFallbackBusy(true);
    try{await playEpisode(player.episode,[player.provider]);}
    finally{setFallbackBusy(false);}
  }

  const years=Array.from({length:46},(_,i)=>new Date().getFullYear()+1-i);
  const episodeCount=selected?Math.max(0,selected.episodes??0):0;
  const rating=selected?.averageScore&&selected.averageScore>0?selected.averageScore.toFixed(1):null;

  return <section className="mido-catalog" aria-label="Каталог аниме">
    <header className="mido-catalog-header"><div><span className="catalog-eyebrow">MIDO DISCOVERY</span><h1>Каталог аниме</h1><p>Открывай новые тайтлы, изучай детали и выбирай, где смотреть.</p></div><div className="mido-catalog-header-meta"><span className="mido-catalog-total">{total.toLocaleString(locale==="ru"?"ru-RU":"en-US")} тайтлов</span><span className="mido-catalog-source">Каталог AniList · Просмотр {preferred==="animego"?"AnimeGO":preferred==="yummyanime"?"YummyAnime":"Anixart с fallback"}</span></div></header>
    <div className="mido-catalog-toolbar">
      <label className="mido-catalog-search"><Search size={17}/><input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Название аниме..." aria-label="Поиск по каталогу"/>{query&&<button type="button" onClick={()=>setQuery("")} aria-label="Очистить поиск"><X size={15}/></button>}</label>
      <label className="mido-source-select"><span>Смотреть через</span><select value={preferred} onChange={e=>setPreferred(e.target.value as PlaybackProviderPreference)}><option value="animego">AnimeGO</option><option value="yummyanime">YummyAnime</option><option value="anixart">Anixart</option></select></label>
      <button type="button" className={"mido-filter-toggle"+(filtersOpen?" is-active":"")} onClick={()=>setFiltersOpen(v=>!v)}><SlidersHorizontal size={16}/> Фильтры</button>
      <div className="mido-grid-switcher" role="group" aria-label="Режим отображения">
        <button type="button" aria-label="Компактная сетка" aria-pressed={grid==="compact"} className={grid==="compact"?"is-active":""} onClick={()=>setGrid("compact")}><Grid2X2 size={17}/></button>
        <button type="button" aria-label="Стандартная сетка" aria-pressed={grid==="standard"} className={grid==="standard"?"is-active":""} onClick={()=>setGrid("standard")}><LayoutGrid size={17}/></button>
        <button type="button" aria-label="Детальный список" aria-pressed={grid==="detailed"} className={grid==="detailed"?"is-active":""} onClick={()=>setGrid("detailed")}><List size={17}/></button>
      </div>
    </div>
    <div className={"mido-catalog-layout"+(!filtersOpen?" filters-collapsed":"")}>
      {filtersOpen&&<aside className="mido-catalog-filters">
        <div className="mido-filter-heading"><strong>Фильтры</strong><button type="button" onClick={()=>{setGenres([]);setFormat(undefined);setStatus(undefined);setYear("");setSort("POPULARITY_DESC");}}>Сбросить</button></div>
        <section className="mido-filter-section"><h3>Жанры</h3><div className="mido-genre-list">{GENRES.map(([value,label])=><label key={value}><input type="checkbox" checked={genres.includes(value)} onChange={()=>setGenres(current=>current.includes(value)?current.filter(v=>v!==value):[...current,value])}/><span>{label}</span></label>)}</div></section>
        <label className="mido-filter-field"><span>Тип</span><select value={format??""} onChange={e=>setFormat((e.target.value||undefined) as AniListBrowseFilters["format"])}>{FORMATS.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
        <label className="mido-filter-field"><span>Статус</span><select value={status??""} onChange={e=>setStatus((e.target.value||undefined) as AniListBrowseFilters["status"])}>{STATUSES.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
        <label className="mido-filter-field"><span>Год выпуска</span><select value={year} onChange={e=>setYear(e.target.value)}><option value="">Любой год</option>{years.map(v=><option key={v} value={v}>{v}</option>)}</select></label>
        <label className="mido-filter-field"><span>Сортировка</span><select value={sort} onChange={e=>setSort(e.target.value as Sort)}>{SORTS.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
        <div className="mido-filter-provider"><strong>Источники просмотра</strong><span className="mido-provider-chip active">AnimeGO</span><span className="mido-provider-chip active">YummyAnime</span><span className="mido-provider-chip unavailable">Anixart · каталог недоступен</span><small>Приоритет задаётся в настройках. Если источник не найдёт серию, будет проверен второй.</small></div>
      </aside>}
      <div className="mido-catalog-results">
        <div className="mido-results-heading"><div><strong>{query.trim()?"Результаты поиска":"Популярное аниме"}</strong><span>{items.length} из {total.toLocaleString(locale==="ru"?"ru-RU":"en-US")}</span></div><span>{SORTS.find(([v])=>v===sort)?.[1]}</span></div>
        {error&&<div className="mido-catalog-error" role="alert">{error}</div>}
        {loading?<div className={"mido-anime-grid mode-"+grid}>{Array.from({length:12},(_,i)=><div className="mido-anime-skeleton" key={i}><span/><i/><i/></div>)}</div>:items.length===0?<div className="mido-catalog-empty"><strong>Ничего не найдено</strong><span>Измени запрос или ослабь фильтры.</span></div>:<div className={"mido-anime-grid mode-"+grid}>{items.map(anime=>{
          const score=anime.averageScore&&anime.averageScore>0?(anime.averageScore).toFixed(1):null;
          return <button type="button" className="mido-anime-card" key={anime.id} onClick={()=>{setSelected(anime);setPlayer(null);setEpisodeError("");setPlayerMessage("");setActionMessage("");}}>
            <span className="mido-anime-poster-wrap">{anime.posterUrl?<img src={anime.posterUrl} alt="" loading="lazy" decoding="async"/>:<span className="mido-anime-poster-fallback">✦</span>}{score&&<span className="mido-anime-rating"><Star size={11} fill="currentColor"/>{score}</span>}</span>
            <span className="mido-anime-card-copy"><strong>{titleOf(anime)}</strong>{grid!=="compact"&&<span className="mido-anime-meta">{anime.year??"Год неизвестен"} · {formatOf(anime)}</span>}{grid!=="compact"&&<span className="mido-anime-genres">{(anime.genres??[]).slice(0,2).join(" · ")}</span>}{grid==="detailed"&&<span className="mido-anime-synopsis">{(anime.synopsis??"Описание пока отсутствует").replace(/<[^>]*>/g," ").slice(0,160)}</span>}</span>
            {grid==="detailed"&&<span className="mido-card-watch"><Play size={13} fill="currentColor"/> Смотреть</span>}
          </button>;
        })}</div>}
        {!loading&&hasNext&&<div className="mido-load-more"><button type="button" onClick={()=>void loadMore()} disabled={moreLoading}>{moreLoading?<><LoaderCircle size={15} className="mido-spin"/> Загружаем...</>:"Загрузить ещё"}</button></div>}
      </div>
    </div>
    {selected&&<div className="mido-catalog-modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setSelected(null);}}>
      <section className="mido-catalog-detail-modal" role="dialog" aria-modal="true" aria-labelledby="mido-catalog-detail-title">
        <header><span>ПОДРОБНОСТИ ТАЙТЛА</span><button type="button" aria-label="Закрыть" onClick={()=>setSelected(null)}><X size={19}/></button></header>
        <div className="mido-detail-hero">{selected.posterUrl&&<img src={selected.posterUrl} alt="" loading="lazy"/>}<div><h2 id="mido-catalog-detail-title">{titleOf(selected)}</h2>{subtitleOf(selected)&&<p>{subtitleOf(selected)}</p>}<div className="mido-detail-facts"><span>{selected.year??"Год неизвестен"}</span><span>{formatOf(selected)}</span>{releaseStatusOf(selected)&&<span>{releaseStatusOf(selected)}</span>}{episodeCount>0&&<span>{episodeCount} эп.</span>}{rating&&<span className="mido-detail-rating"><Star size={13} fill="currentColor"/> {rating}</span>}</div><div className="mido-anime-genres">{(selected.genres??[]).map(g=><span key={g}>{g}</span>)}</div><button type="button" className="mido-add-library" disabled={adding} onClick={()=>void addSelected()}>{adding?<LoaderCircle size={15} className="mido-spin"/>:<Plus size={15}/>} {adding?"Добавляем...":"Добавить в библиотеку"}</button>{actionMessage&&<small className="mido-detail-message" role="status">{actionMessage}</small>}</div></div>
        <p className="mido-detail-description">{(selected.synopsis??"Описание пока отсутствует.").replace(/<[^>]*>/g," ")}</p>
        <section className="mido-detail-playback"><div><h3>Смотреть в Mido</h3><p>Приоритет: {preferred==="animego"?"AnimeGO":preferred==="yummyanime"?"YummyAnime":"Anixart"}. Если серия недоступна, приложение проверит другой источник.</p></div>
          {episodeCount>0?<div className="mido-detail-episodes">{Array.from({length:Math.min(episodeCount,24)},(_,i)=>i+1).map(n=><button type="button" key={n} onClick={()=>void playEpisode(n)} disabled={episodeBusy!==null}>{episodeBusy===n?<LoaderCircle size={13} className="mido-spin"/>:<Play size={12}/>} Серия {n}</button>)}</div>:<p>Количество серий пока неизвестно.</p>}
          {episodeError&&<p className="mido-player-error" role="alert">{episodeError}</p>}{playerMessage&&<p className="mido-player-message" role="status">{playerMessage}</p>}
          {player&&<div className="mido-player-frame"><div><strong>{titleOf(selected)} · Серия {player.episode}</strong><span>{providerName[player.provider]} · {player.voice}</span><button type="button" onClick={()=>void retryFallback()} disabled={fallbackBusy}>{fallbackBusy?"Ищем...":"Попробовать другой источник"}</button></div><iframe key={player.url} src={player.url} title={titleOf(selected)+" episode "+player.episode} allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" onLoad={()=>setPlayerLoaded(true)} onError={()=>{setPlayerLoaded(true);void retryFallback();}}/></div>}
          {preferred==="anixart"&&<small className="mido-detail-message">Anixart сейчас доступен для импорта личных списков, но его каталог и веб-плеер не подключены. Воспроизведение проверяется через AnimeGO и YummyAnime.</small>}
        </section>
      </section>
    </div>}
  </section>;
}
