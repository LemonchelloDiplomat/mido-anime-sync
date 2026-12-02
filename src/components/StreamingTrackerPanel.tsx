import { useEffect, useState } from "react";
import type { AnimeIdentity, AnimeListEntry } from "../core/types.js";
import { normalizeYummyLists, yummyTrackerApi, type YummyAccountStatus } from "../services/streaming-tracker-api.js";

type LibraryRow = { anime: AnimeIdentity; entry: AnimeListEntry | undefined };
type NormalizedRow = { anime: AnimeIdentity; entry: AnimeListEntry };

function UnavailableProviderRow({ id, mark, name, detail }: {
  id: "animego" | "anixart";
  mark: string;
  name: string;
  detail: string;
}) {
  return <article className="integration-provider streaming-provider-row" data-provider={id}>
    <div className={"integration-provider-mark integration-provider-mark--" + id} aria-hidden="true"><span>{mark}</span></div>
    <div className="integration-provider-info">
      <h3>{name}</h3>
      <p>{detail}</p>
    </div>
    <div className="integration-state">{id === "animego" ? "API не подтверждён" : "API недоступен"}</div>
    <div className="streaming-provider-actions">
      <button className="add-button" type="button" disabled title="Кнопка станет доступна после появления разрешённого API">Импорт списка</button>
      <button className="secondary-button" type="button" disabled title="Нет подтверждённого API для синхронизации">Синхронизировать</button>
      <button className="secondary-button" type="button" disabled>Отключить</button>
    </div>
  </article>;
}

export function StreamingTrackerPanel({ items, onImport, onImportAnixart, onConnected }: {
  items: LibraryRow[];
  onImport: (rows: NormalizedRow[]) => Promise<void>;
  /** Imports the user's official Anixart CSV/TXT bookmark export. */
  onImportAnixart: (file: File) => Promise<{ imported: number; skipped: number }>;
  onConnected?: () => void;
}) {
  const [status,setStatus]=useState<YummyAccountStatus|null>(null);
  const [login,setLogin]=useState("");
  const [password,setPassword]=useState("");
  const [captcha,setCaptcha]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const [importCount,setImportCount]=useState<number|null>(null);
  const [anixartImportBusy,setAnixartImportBusy]=useState(false);
  async function refresh(){
    const next=await yummyTrackerApi.status(); setStatus(next);
    if(next.connected){const payload=await yummyTrackerApi.lists();setImportCount(normalizeYummyLists(payload).length);}
  }
  useEffect(()=>{void refresh().catch(e=>setError(e instanceof Error?e.message:"Не удалось проверить YummyAnime."));},[]);
  async function connect(){
    setBusy(true);setError("");setMessage("");
    try{await yummyTrackerApi.login(login,password,captcha.trim()||undefined);setPassword("");setCaptcha("");await refresh();onConnected?.();setMessage("Аккаунт YummyAnime подключён.");}
    catch(e){setError(e instanceof Error?e.message:"Не удалось подключить аккаунт.");}
    finally{setBusy(false);}
  }
  async function importList(){
    setBusy(true);setError("");setMessage("");
    try{
      const payload=await yummyTrackerApi.lists();
      const rows=normalizeYummyLists(payload);
      await onImport(rows);
      setImportCount(rows.length);
      if(rows.length){
        setMessage("Импортировано записей: "+rows.length+" из "+(payload.diagnostics?.fetchedRows??payload.entries.length)+" полученных записей.");
      }else{
        const diagnostics=payload.diagnostics;
        const summary=diagnostics?.lists.map(list=>"#"+(list.listId??"?")+" "+(list.label||"без названия")+": "+list.rowCount+(list.skipped?" ("+list.skipped+")":"")+(list.firstRowKeys?.length?" [поля: "+list.firstRowKeys.join(", ")+(list.firstAnimeKeys?.length?"; anime: "+list.firstAnimeKeys.join(", "):"")+(list.firstUserKeys?.length?"; user: "+list.firstUserKeys.join(", "):"")+"]":"")).join("; ");
        setMessage("Распознано 0 записей. API вернуло "+(diagnostics?.fetchedRows??payload.entries.length)+" записей в "+(diagnostics?.definitionsCount??payload.lists.length)+" списках. "+(summary?"Диагностика: "+summary:"Проверь локальный API и формат ответа."));
        console.info("[Mido] YummyAnime safe import diagnostics",diagnostics??{listCount:payload.lists.length,entryCount:payload.entries.length});
      }
    }
    catch(e){setError(e instanceof Error?e.message:"Не удалось импортировать список.");}
    finally{setBusy(false);}
  }
  async function importAnixartFile(file: File | undefined){
    if(!file) return;
    setAnixartImportBusy(true);setError("");setMessage("");
    try{
      const result=await onImportAnixart(file);
      setMessage("Anixart: распознано "+result.imported+" записей; пропущено "+result.skipped+". Проверь предварительный просмотр и подтверди импорт.");
    }catch(e){setError(e instanceof Error?e.message:"Не удалось импортировать экспорт Anixart.");}
    finally{setAnixartImportBusy(false);}
  }
  async function disconnect(){
    setBusy(true);setError("");setMessage("");
    try{await yummyTrackerApi.logout();setStatus({...status!,connected:false,username:null});setMessage("Аккаунт отключён.");}
    catch(e){setError(e instanceof Error?e.message:"Не удалось отключить аккаунт.");}
    finally{setBusy(false);}
  }
  return <div className="streaming-provider-list">
    <article className="integration-provider streaming-provider-row streaming-tracker-provider" data-provider="yummyanime">
      <div className="integration-provider-mark integration-provider-mark--yummyanime" aria-hidden="true"><span>YA</span></div>
      <div className="integration-provider-info">
        <h3>YummyAnime</h3>
        <p>{status?.connected?"Подключён аккаунт: "+(status.username||"пользователь"):"Авторизация через API YummyAnime."}{!status?.configured?" Добавь YUMMY_APPLICATION_TOKEN в .env.local.":""}</p>
      </div>
      <div className={"integration-state "+(status?.connected?"connected":"")}>
        {!status?"Проверка...":status.connected?"Подключён":status.configured?"Не подключён":"Не настроен"}
      </div>
      {status?.connected ? <div className="streaming-provider-actions">
        <button className="add-button" disabled={busy} onClick={()=>void importList()}>{busy?"Подождите...":"Импорт списка"}</button>
                <button className="secondary-button" disabled={busy} onClick={()=>void disconnect()}>Отключить</button>
      </div> : <div className="streaming-provider-actions">
        <button className="add-button" disabled={busy||!status?.configured||!login.trim()||!password} onClick={()=>void connect()}>{busy?"Подключение...":"Подключить"}</button>
      </div>}
    </article>
    {status?.connected && <div className="streaming-provider-expanded">
      <p>Распознано записей: {importCount??"не проверено"}. Импорт списка используется для первоначального добавления тайтлов. Статус, прогресс, оценка и избранное синхронизируются автоматически из локальной библиотеки.</p>
    </div>}
    {!status?.connected && <div className="streaming-provider-login">
      <input value={login} onChange={event=>setLogin(event.target.value)} placeholder="Логин YummyAnime" autoComplete="username"/>
      <input value={password} onChange={event=>setPassword(event.target.value)} placeholder="Пароль" type="password" autoComplete="current-password"/>
      <input value={captcha} onChange={event=>setCaptcha(event.target.value)} placeholder="Ответ hCaptcha, если запрошен" autoComplete="off"/>
    </div>}
    <UnavailableProviderRow id="animego" mark="AG" name="AnimeGO" detail="Каталог и просмотр доступны. Авторизация и управление списком через API пока не подтверждены."/>
    <article className="integration-provider streaming-provider-row" data-provider="anixart"><div className="integration-provider-mark integration-provider-mark--anixart" aria-hidden="true"><span>AX</span></div><div className="integration-provider-info"><h3>Anixart</h3><p>Мобильный аккаунт подключим через прямой native HTTP API. Пока доступен ручной импорт официального CSV/TXT-экспорта.</p></div><div className="integration-state">Аккаунт не подключён</div><div className="streaming-provider-actions"><label className="add-button" aria-disabled={anixartImportBusy}>{anixartImportBusy?"Импорт...":"Импорт CSV/TXT"}<input type="file" accept=".csv,.txt,text/csv,text/plain" disabled={anixartImportBusy} onChange={event=>{const file=event.currentTarget.files?.[0];void importAnixartFile(file);event.currentTarget.value="";}} hidden /></label></div></article>
    {message&&<p className="streaming-provider-feedback" role="status">{message}</p>}
    {error&&<p className="error-message" role="alert">{error}</p>}
  </div>;
}
