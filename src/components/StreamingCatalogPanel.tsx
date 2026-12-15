import { useEffect, useMemo, useRef, useState } from "react";
import { Grid2X2, LayoutGrid, List, LoaderCircle, Play, Plus, Search, SlidersHorizontal, Star, X } from "lucide-react";
import type { AnimeIdentity } from "../core/types.js";
import { browseAniListAnime, type AniListBrowseFilters } from "../services/anilist.js";
import { getPlaybackFallbackEnabled, getPlaybackProviderPreference, setPlaybackProviderPreference, type PlaybackProviderPreference } from "../services/catalog-preferences.js";
import { getAnimeGoSearchSuggestions, isDirectMediaUrl, resolveEpisodePlayer, type EpisodePlayerResult } from "../services/streaming-resolver.js";
import type { AppLocale } from "../i18n.js";

type Props = { query?: string; onImport: (anime: AnimeIdentity) => Promise<void>; isInLibrary?: (anime: AnimeIdentity) => boolean; locale?: AppLocale };
type GridMode = "compact" | "standard" | "detailed";
type Sort = NonNullable<AniListBrowseFilters["sort"]>;
type Player = EpisodePlayerResult;
const GRID_KEY = "mido.catalog.grid-mode";
const PAGE_SIZE = 24;
const GENRES = [["Action","Экшен"],["Adventure","Приключения"],["Comedy","Комедия"],["Drama","Драма"],["Ecchi","Этти"],["Fantasy","Фэнтези"],["Horror","Ужасы"],["Mahou Shoujo","Махо-сёдзё"],["Mecha","Меха"],["Music","Музыка"],["Mystery","Мистика"],["Psychological","Психология"],["Romance","Романтика"],["Sci-Fi","Фантастика"],["Slice of Life","Повседневность"],["Sports","Спорт"],["Supernatural","Сверхъестественное"],["Thriller","Триллер"]] as const;
const FORMATS = [["","Все типы"],["TV","Сериал"],["TV_SHORT","Короткий сериал"],["MOVIE","Фильм"],["SPECIAL","Спешл"],["OVA","OVA"],["ONA","ONA"],["MUSIC","Музыкальное"]] as const;
const STATUSES = [["","Любой статус"],["RELEASING","Онгоинг"],["FINISHED","Завершён"],["NOT_YET_RELEASED","Анонс"],["HIATUS","Приостановлен"],["CANCELLED","Отменён"]] as const;
const SORTS: Array<[Sort,string]> = [["POPULARITY_DESC","Популярность"],["SCORE_DESC","Рейтинг"],["START_DATE_DESC","Дата выхода"],["FAVOURITES_DESC","Избранное"],["TRENDING_DESC","Тренды"],["TITLE_ROMAJI","Название"]];
const providerName: Record<PlaybackProviderPreference,string> = { animego:"AnimeGO", yummyanime:"YummyAnime", anixart:"Anixart" };

function readGrid(): GridMode {
  try { const value=window.localStorage.getItem(GRID_KEY); return value==="compact"||value==="detailed"?value:"standard"; }
  catch { return "standard"; }
}
function titleOf(a: AnimeIdentity) { return a.titles.russian||a.titles.english||a.titles.romaji||a.titles.native||a.titles.synonyms[0]||"Без названия"; }
function subtitleOf(a: AnimeIdentity) { return a.titles.romaji||a.titles.native||a.titles.english||""; }
function formatOf(a: AnimeIdentity) { return ({TV:"Сериал",TV_SHORT:"Короткий сериал",MOVIE:"Фильм",OVA:"OVA",ONA:"ONA",SPECIAL:"Спешл",MUSIC:"Музыкальное"} as Record<string,string>)[a.format??""]??"Аниме"; }
function releaseStatusOf(a: AnimeIdentity) { return a.releaseStatus==="ONGOING"?"Онгоинг":a.releaseStatus==="RELEASED"?"Вышел":a.releaseStatus==="ANNOUNCED"?"Анонс":null; }

export function StreamingCatalogPanel({query:initialQuery="",onImport,isInLibrary,locale="ru"}:Props) {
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
  const [catalogRetry,setCatalogRetry]=useState(0);
  const [selected,setSelected]=useState<AnimeIdentity|null>(null);
  const [adding,setAdding]=useState(false);
  const [actionMessage,setActionMessage]=useState("");
  const [episodeBusy,setEpisodeBusy]=useState<number|null>(null);
  const [episodeSelection,setEpisodeSelection]=useState(1);
  const [episodeError,setEpisodeError]=useState("");
  const [animeGoSuggestions,setAnimeGoSuggestions]=useState<ReturnType<typeof getAnimeGoSearchSuggestions>>([]);
  const [manualAnimeGoInput,setManualAnimeGoInput]=useState("");
  const [playerMessage,setPlayerMessage]=useState("");
  const [player,setPlayer]=useState<Player|null>(null);
  const [playerLoaded,setPlayerLoaded]=useState(false);
  const [playerTimedOut,setPlayerTimedOut]=useState(false);
  const [fallbackBusy,setFallbackBusy]=useState(false);
  const [preferred,setPreferred]=useState<PlaybackProviderPreference>(getPlaybackProviderPreference);
  const [fallbackEnabled]=useState(getPlaybackFallbackEnabled);
  const moreControllerRef=useRef<AbortController|null>(null);

  useEffect(()=>{if(!player||player.playerType!=="iframe"||playerLoaded)return;const timer=window.setTimeout(()=>{setPlayerTimedOut(true);if(fallbackEnabled)void retryFallback();},15000);return()=>window.clearTimeout(timer);},[player,playerLoaded,fallbackEnabled,preferred]);

  const filters=useMemo<AniListBrowseFilters>(()=>({...(query.trim()?{query:query.trim()}:{}),perPage:PAGE_SIZE,genres,...(format?{format}:{}),...(status?{status}:{}),...(year?{year:Number(year)}:{}),sort}),[query,genres,format,status,year,sort]);

  useEffect(()=>{
    let active=true; const controller=new AbortController(); moreControllerRef.current?.abort(); moreControllerRef.current=null; setMoreLoading(false); setLoading(true); setError(""); setPage(1);
    const timer=window.setTimeout(()=>{void browseAniListAnime({...filters,page:1},controller.signal).then(result=>{
      if(!active)return;setItems(result.items);setHasNext(result.hasNextPage);setTotal(result.total);
    }).catch(reason=>{if(!active||(reason instanceof Error&&reason.name==="AbortError"))return;setItems([]);setHasNext(false);setError(reason instanceof Error?reason.message:"Не удалось загрузить каталог.");}).finally(()=>{if(active)setLoading(false);});},query.trim()?280:0);
    return()=>{active=false;controller.abort();moreControllerRef.current?.abort();moreControllerRef.current=null;window.clearTimeout(timer);};
  },[filters,catalogRetry]);

  useEffect(()=>{try{window.localStorage.setItem(GRID_KEY,grid);}catch{/* optional preference */}},[grid]);

  async function loadMore(){
    if(moreLoading||!hasNext)return;
    const controller=new AbortController();
    const next=page+1;
    moreControllerRef.current=controller;
    setMoreLoading(true);setError("");
    try{
      const result=await browseAniListAnime({...filters,page:next},controller.signal);
      if(controller.signal.aborted||moreControllerRef.current!==controller)return;
      setItems(current=>[...current,...result.items.filter(item=>!current.some(old=>old.id===item.id))]);
      setPage(next);setHasNext(result.hasNextPage);setTotal(result.total);
    }catch(reason){
      if(!controller.signal.aborted&&moreControllerRef.current===controller)setError(reason instanceof Error?reason.message:"Не удалось загрузить следующую страницу.");
    }finally{
      if(moreControllerRef.current===controller){moreControllerRef.current=null;setMoreLoading(false);}
    }
  }
  async function addSelected(){
    if(!selected||adding)return;setAdding(true);setActionMessage("");
    try{await onImport(selected);setActionMessage("Добавлено в библиотеку");}
    catch(reason){setActionMessage(reason instanceof Error?reason.message:"Не удалось добавить аниме.");}
    finally{setAdding(false);}
  }
  async function playEpisode(number:number,source:PlaybackProviderPreference=preferred,excludeSources:PlaybackProviderPreference[]=[],excludePlayers:string[]=[],animegoExternalId?:string){
    if(!selected||episodeBusy!==null)return;
    setEpisodeBusy(number);setEpisodeError("");setPlayerMessage("");setPlayerTimedOut(false);if(animegoExternalId)setAnimeGoSuggestions([]);
    try{
      const result=await resolveEpisodePlayer(selected,number,source,{excludeSources,excludePlayers,...(animegoExternalId?{animegoExternalId}:{})});
      setPlayerLoaded(result.playerType==="direct");
      setPlayer(result);
      if(source==="animego"&&result.source!=="animego")setAnimeGoSuggestions(getAnimeGoSearchSuggestions(selected));
      setPlayerMessage(source===result.source?"Источник просмотра: "+providerName[result.source]+".":(result.fallbackReason?"Не удалось запустить "+providerName[result.fallbackFrom??source]+": "+result.fallbackReason+" ":"")+"Источник автоматически изменён на "+providerName[result.source]+".");
    }catch(reason){
      if(source==="animego")setAnimeGoSuggestions(getAnimeGoSearchSuggestions(selected));
      setEpisodeError(reason instanceof Error?reason.message:"Не удалось найти плеер.");
    }finally{setEpisodeBusy(null);}
  }
  function manualAnimeGoId(value:string):string|null {
    const input=value.trim();
    if(!input)return null;
    try{
      const url=new URL(input);
      if(url.protocol!=="https:"||!/(^|\\.)animego\\.me$/i.test(url.hostname))return null;
      return url.pathname.match(/^\\/anime\\/([\\p{L}\\p{N}-]+)\\/?$/u)?.[1]??null;
    }catch{
      return /^[\\p{L}\\p{N}-]+$/u.test(input)?input:null;
    }
  }
  async function retryFallback(){
    if(!player||fallbackBusy||episodeBusy!==null)return;
    setFallbackBusy(true);
    try{await playEpisode(player.episodeNumber,player.source,[],[player.source+":"+player.playerProvider]);}
    finally{setFallbackBusy(false);}
  }

  const currentYear=new Date().getFullYear();
  const years=Array.from({length:currentYear+2-1960},(_,i)=>currentYear+1-i);
  const episodeCount=selected?Math.max(0,selected.episodes??0):0;
  const rating=selected?.averageScore&&selected.averageScore>0?selected.averageScore.toFixed(1):null;
  const selectedIsInLibrary=selected?Boolean(isInLibrary?.(selected)):false;

  return <section className="mido-catalog" aria-label="Каталог аниме">
    <header className="mido-catalog-header"><div><span className="catalog-eyebrow">MIDO DISCOVERY</span><h1>Каталог аниме</h1><p>Открывай новые тайтлы, изучай детали и выбирай, где смотреть.</p></div><div className="mido-catalog-header-meta"><span className="mido-catalog-total">{error&&items.length===0?"Каталог недоступен":total.toLocaleString(locale==="ru"?"ru-RU":"en-US")+" тайтлов"}</span><span className="mido-catalog-source">Каталог AniList · Плеер {providerName[preferred]}</span></div></header>
    <div className="mido-catalog-toolbar">
      <label className="mido-catalog-search"><Search size={17}/><input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Название аниме..." aria-label="Поиск по каталогу"/>{query&&<button type="button" onClick={()=>setQuery("")} aria-label="Очистить поиск"><X size={15}/></button>}</label>
      <label className="mido-source-select"><span>Плеер по умолчанию</span><select value={preferred} onChange={e=>{const value=e.target.value as PlaybackProviderPreference;setPreferred(value);setPlaybackProviderPreference(value);}}><option value="animego">AnimeGO</option><option value="yummyanime">YummyAnime</option><option value="anixart" disabled>Anixart (скоро)</option></select></label>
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
      </aside>}
      <div className="mido-catalog-results">
        <div className="mido-results-heading"><div><strong>{query.trim()?"Результаты поиска":"Популярное аниме"}</strong><span>{error&&items.length===0?"Данные недоступны":items.length+" из "+total.toLocaleString(locale==="ru"?"ru-RU":"en-US")}</span></div><span>{SORTS.find(([v])=>v===sort)?.[1]}</span></div>
        {error&&items.length>0&&<div className="mido-catalog-error" role="alert"><p>{error}</p><button type="button" onClick={()=>void loadMore()} disabled={moreLoading}>{moreLoading?"Загружаем...":"Повторить загрузку"}</button></div>}{loading?<div className={"mido-anime-grid mode-"+grid}>{Array.from({length:12},(_,i)=><div className="mido-anime-skeleton" key={i}><span/><i/><i/></div>)}</div>:error&&items.length===0?<div className="mido-catalog-error" role="alert"><strong>Не удалось загрузить каталог</strong><p>{error}</p><button type="button" onClick={()=>setCatalogRetry(value=>value+1)}>Повторить</button></div>:items.length===0?<div className="mido-catalog-empty"><strong>Ничего не найдено</strong><span>Измени запрос или ослабь фильтры.</span></div>:<div className={"mido-anime-grid mode-"+grid}>{items.map(anime=>{
          const score=anime.averageScore&&anime.averageScore>0?(anime.averageScore).toFixed(1):null;
          return <button type="button" className="mido-anime-card" key={anime.id} onClick={()=>{setSelected(anime);setEpisodeSelection(1);setPlayer(null);setPlayerTimedOut(false);setEpisodeError("");setAnimeGoSuggestions([]);setPlayerMessage("");setActionMessage("");}}>
            <span className="mido-anime-poster-wrap">{anime.posterUrl?<img src={anime.posterUrl} alt="" loading="lazy" decoding="async"/>:<span className="mido-anime-poster-fallback">✦</span>}{score&&<span className="mido-anime-rating"><Star size={11} fill="currentColor"/>{score}</span>}</span>
            <span className="mido-anime-card-copy"><strong>{titleOf(anime)}</strong>{grid!=="compact"&&<span className="mido-anime-meta">{anime.year??"Год неизвестен"} · {formatOf(anime)}</span>}{grid!=="compact"&&<span className="mido-anime-genres">{(anime.genres??[]).slice(0,2).join(" · ")}</span>}{grid==="detailed"&&anime.synopsis&&<span className="mido-anime-synopsis">{anime.synopsis.slice(0,160)}{anime.synopsis.length>160?"…":""}</span>}</span>
            {grid==="detailed"&&<span className="mido-card-watch"><Play size={13} fill="currentColor"/> Смотреть</span>}
          </button>;
        })}</div>}
        {!loading&&hasNext&&<div className="mido-load-more"><button type="button" onClick={()=>void loadMore()} disabled={moreLoading}>{moreLoading?<><LoaderCircle size={15} className="mido-spin"/> Загружаем...</>:"Загрузить ещё"}</button></div>}
      </div>
    </div>
    {selected&&<main className="mido-catalog-detail-page" aria-labelledby="mido-catalog-detail-title">
      <section className="mido-catalog-detail-content">
        <button type="button" className="mido-detail-back" onClick={()=>setSelected(null)}>← Назад в каталог</button>
        <div className="mido-detail-kicker">MIDO DISCOVERY · СТРАНИЦА ТАЙТЛА</div>
        <div className="mido-detail-hero">{selected.posterUrl&&<img src={selected.posterUrl} alt="" loading="lazy"/>}<div><h2 id="mido-catalog-detail-title">{titleOf(selected)}</h2>{subtitleOf(selected)&&<p>{subtitleOf(selected)}</p>}<div className="mido-detail-facts"><span>{selected.year??"Год неизвестен"}</span><span>{formatOf(selected)}</span>{releaseStatusOf(selected)&&<span>{releaseStatusOf(selected)}</span>}{episodeCount>0&&<span>{episodeCount} эп.</span>}{rating&&<span className="mido-detail-rating"><Star size={13} fill="currentColor"/> {rating}</span>}</div><div className="mido-anime-genres">{(selected.genres??[]).map(g=><span key={g}>{g}</span>)}</div><button type="button" className="mido-add-library" disabled={adding||selectedIsInLibrary} onClick={()=>void addSelected()}>{adding?<LoaderCircle size={15} className="mido-spin"/>:selectedIsInLibrary?null:<Plus size={15}/>} {adding?"Добавляем...":selectedIsInLibrary?"В библиотеке":"Добавить в библиотеку"}</button>{actionMessage&&<small className="mido-detail-message" role="status">{actionMessage}</small>}</div></div>
        {selected.synopsis&&<section className="mido-detail-description"><h3>Описание</h3><p>{selected.synopsis}</p></section>}
        <section className="mido-detail-playback"><div><h3>Смотреть в Mido</h3><p>Приоритет: {providerName[preferred]}. {fallbackEnabled?"Если серия или плеер недоступны, Mido попробует следующие источники.":"Автоматический резервный поиск отключён в настройках."}</p></div>
          {episodeCount>0?<div className="mido-detail-episodes"><label>Серия<select value={episodeSelection} onChange={event=>setEpisodeSelection(Number(event.target.value))}>{Array.from({length:episodeCount},(_,i)=>i+1).map(n=><option key={n} value={n}>{n}</option>)}</select></label><button type="button" onClick={()=>void playEpisode(episodeSelection)} disabled={episodeBusy!==null}>{episodeBusy===episodeSelection?<LoaderCircle size={13} className="mido-spin"/>:<Play size={12}/>} Смотреть</button></div>:<p>Количество серий пока неизвестно.</p>}
          <div className="mido-player-sources" aria-label="Выбор источника просмотра"><button type="button" onClick={()=>void playEpisode(player?.episodeNumber??episodeSelection,"animego")} disabled={episodeBusy!==null}>AnimeGO</button><button type="button" onClick={()=>void playEpisode(player?.episodeNumber??episodeSelection,"yummyanime")} disabled={episodeBusy!==null}>YummyAnime</button><button type="button" disabled title="Поддерживаемый Anixart-плеер пока не подключён">Anixart · скоро</button></div>
          {episodeError&&<p className="mido-player-error" role="alert">{episodeError}</p>}{animeGoSuggestions.length>0&&<div className="mido-player-message mido-animego-suggestions" role="group" aria-label="Возможные совпадения AnimeGO"><strong>Возможно, это нужный тайтл?</strong><span>AnimeGO вернул близкие варианты. Проверь название перед запуском:</span>{animeGoSuggestions.map(candidate=><button type="button" key={candidate.externalId} disabled={episodeBusy!==null} onClick={()=>void playEpisode(episodeSelection,"animego",[],[],candidate.externalId)}>Подтвердить «{candidate.title}» · совпадение {Math.round(candidate.score*100)}%</button>)}</div>}<div className="mido-player-manual-animego">
            <label>Вставить ссылку или ID AnimeGO
              <input type="text" value={manualAnimeGoInput} onChange={event=>setManualAnimeGoInput(event.target.value)} placeholder="https://animego.me/anime/... или slug"/>
            </label>
            <button type="button" disabled={episodeBusy!==null||!manualAnimeGoInput.trim()} onClick={()=>{
              const id=manualAnimeGoId(manualAnimeGoInput);
              if(!id){setEpisodeError("Введи ID или ссылку вида https://animego.me/anime/slug.");return;}
              void playEpisode(episodeSelection,"animego",[],[],id);
            }}>Открыть AnimeGO по ID</button>
          </div>{playerMessage&&<p className="mido-player-message" role="status">{playerMessage}</p>}
          {player&&<div className="mido-player-frame"><div><strong>{titleOf(selected)} · Серия {player.episodeNumber}</strong><span>{providerName[player.source]} · {player.playerProvider} · {player.translation}</span><button type="button" onClick={()=>void retryFallback()} disabled={fallbackBusy}>{fallbackBusy?"Ищем...":"Другой источник"}</button><a href={player.url} target="_blank" rel="noreferrer">Открыть отдельно</a></div>{player.voices.some(v=>v.playerUrl)&&<label className="mido-player-voice">Плеер<select disabled={[...new Set(player.voices.filter(v=>v.playerUrl).map(v=>v.playerName||"Сайт"))].length<=1} value={player.selectedVoice.playerName||"Сайт"} onChange={event=>{const voice=player.voices.find(item=>item.playerUrl&&(item.playerName||"Сайт")===event.target.value);if(voice?.playerUrl)setPlayer({...player,url:voice.playerUrl,embedUrl:voice.playerUrl,selectedVoice:voice,translation:voice.name,playerProvider:voice.playerName||"Сайт",isDirectStream:isDirectMediaUrl(voice.playerUrl),playerType:isDirectMediaUrl(voice.playerUrl)?"direct":"iframe"});setPlayerLoaded(false);setPlayerTimedOut(false);}}>{[...new Set(player.voices.filter(v=>v.playerUrl).map(v=>v.playerName||"Сайт"))].map(name=><option key={name} value={name}>{name}</option>)}</select></label>}{player.voices.some(v=>v.playerUrl)&&<label className="mido-player-voice">Озвучка<select disabled={player.voices.filter(v=>v.playerUrl).length<=1} value={player.selectedVoice.externalId} onChange={event=>{const voice=player.voices.find(item=>item.externalId===event.target.value);if(voice?.playerUrl)setPlayer({...player,url:voice.playerUrl,embedUrl:voice.playerUrl,selectedVoice:voice,translation:voice.name,playerProvider:voice.playerName||"Сайт",isDirectStream:isDirectMediaUrl(voice.playerUrl),playerType:isDirectMediaUrl(voice.playerUrl)?"direct":"iframe"});setPlayerLoaded(false);setPlayerTimedOut(false);}}>{player.voices.filter(v=>v.playerUrl).map(voice=><option key={voice.externalId} value={voice.externalId}>{voice.name}{voice.playerName?" · "+voice.playerName:""}</option>)}</select></label>}{player.playerType==="direct"?<video key={player.url} src={player.url} controls playsInline onError={()=>{setEpisodeError("Прямой поток не удалось воспроизвести. Проверяем резервный источник…");void retryFallback();}}/>:<><iframe key={player.url} src={player.url} title={titleOf(selected)+" episode "+player.episodeNumber} allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" onLoad={()=>setPlayerLoaded(true)} onError={()=>{setPlayerLoaded(true);void retryFallback();}}/>{!playerLoaded&&!playerTimedOut&&<p className="mido-player-loading">Подключаем плеер…</p>}</>}{playerTimedOut&&<p className="mido-player-error" role="status">Встроенный плеер не подтвердил загрузку за 15 секунд. Некоторые сайты блокируют iframe или не сообщают об ошибке. Попробуй открыть отдельно или переключить источник.</p>}{player.playerType==="iframe"&&<small className="mido-detail-message">Загрузка iframe не подтверждает, что видео действительно воспроизводится. Если плеер пустой или показывает ошибку, переключи источник либо открой его отдельно.</small>}</div>}
          {preferred==="anixart"&&<small className="mido-detail-message">Anixart сейчас не имеет подключённого поддерживаемого адаптера воспроизведения. При включённом резервном поиске Mido проверит AnimeGO и YummyAnime.</small>}
        </section>
      </section>
    </main>}
  </section>;
}
