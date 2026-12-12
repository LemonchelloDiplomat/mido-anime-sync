import { useEffect, useMemo, useState } from "react";
import { translate, type AppLocale } from "../i18n.js";
import type { AnimeIdentity, AnimeListEntry, AnimeStatus } from "../core/types.js";
import { normalizeYummyLists, yummyTrackerApi, type YummyAccountStatus } from "../services/streaming-tracker-api.js";
import { runConfirmedTrackerWrites } from "../services/streaming-tracker-write-queue.js";

type LibraryRow = { anime: AnimeIdentity; entry: AnimeListEntry | undefined };
type NormalizedRow = { anime: AnimeIdentity; entry: AnimeListEntry };
const STATUSES: AnimeStatus[] = ["PLANNING","WATCHING","COMPLETED","ON_HOLD","DROPPED","REWATCHING"];
const STATUS_KEYS: Record<AnimeStatus,string> = { PLANNING:"statusPlanning", WATCHING:"statusWatching", COMPLETED:"statusCompleted", ON_HOLD:"statusOnHold", DROPPED:"statusDropped", REWATCHING:"statusRewatching" };

export function StreamingTrackerPanel({ items, onImport, locale }: {
  items: LibraryRow[];
  locale: AppLocale;
  onImport: (rows: NormalizedRow[]) => Promise<void>;
  /** Kept temporarily for compatibility with the previous Anixart file-import caller. */
  onImportAnixart: (file: File) => Promise<{ imported: number; skipped: number }>;
}) {
  const tr = (key: string) => translate(locale, "settings", key);
  const fmt = (key: string, values: Record<string, string | number>) => Object.entries(values).reduce((message, [name, value]) => message.replaceAll(`{{${name}}}`, String(value)), tr(key));
  const [status,setStatus]=useState<YummyAccountStatus|null>(null);
  const [login,setLogin]=useState("");
  const [password,setPassword]=useState("");
  const [captcha,setCaptcha]=useState("");
  const [lists,setLists]=useState<Array<Record<string,unknown>>>([]);
  const [mapping,setMapping]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const [importCount,setImportCount]=useState<number|null>(null);
  const options=useMemo(()=>lists.flatMap(list=>{
    const id=String(list.id??""); const label=String(list.name??list.title??list.label??(tr("listName")+" "+id));
    return ["0","1","2","3","5"].includes(id)?[{value:id,label}]:[];
  }),[lists,locale]);
  async function refresh(){
    const next=await yummyTrackerApi.status(); setStatus(next);
    if(next.connected){const payload=await yummyTrackerApi.lists();setLists(payload.lists);setImportCount(normalizeYummyLists(payload).length);}
  }
  useEffect(()=>{void refresh().catch(e=>setError(e instanceof Error?e.message:tr("yummyStatusCheckFailed")));},[]);
  async function connect(){
    setBusy(true);setError("");setMessage("");
    try{await yummyTrackerApi.login(login,password,captcha.trim()||undefined);setPassword("");setCaptcha("");await refresh();setMessage(tr("yummyAccountConnected"));}
    catch(e){setError(e instanceof Error?e.message:tr("yummyConnectFailed"));}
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
        setMessage(fmt("yummyImportCountSummary", { imported: rows.length, fetched: payload.diagnostics?.fetchedRows??payload.entries.length }));
      }else{
        const diagnostics=payload.diagnostics;
        const summary=diagnostics?.lists.map(list=>"#"+(list.listId??"?")+" "+(list.label||tr("untitledList"))+": "+list.rowCount+(list.skipped?" ("+tr("skipped")+" "+list.skipped+")":"")+(list.firstRowKeys?.length?" [" + tr("fields") + ": "+list.firstRowKeys.join(", ")+(list.firstAnimeKeys?.length?"; " + tr("animeFields") + ": "+list.firstAnimeKeys.join(", "):"")+(list.firstUserKeys?.length?"; " + tr("userFields") + ": "+list.firstUserKeys.join(", "):"")+"]":"")).join("; ");
        setMessage(fmt("yummyImportZeroSummary", { fetched: diagnostics?.fetchedRows??payload.entries.length, lists: diagnostics?.definitionsCount??payload.lists.length, details: summary ? fmt("yummyImportDiagnostics", { summary }) : tr("yummyImportCheckApi") }));
        console.info("[Mido] YummyAnime safe import diagnostics",diagnostics??{listCount:payload.lists.length,entryCount:payload.entries.length});
      }
    }
    catch(e){setError(e instanceof Error?e.message:tr("yummyImportFailed"));}
    finally{setBusy(false);}
  }
  async function syncStatuses(){
    setBusy(true);setError("");setMessage("");
    try{
      let skipped=0;
      const counts=new Map<string,number>();
      for(const item of items){
        const externalId=item.anime.externalIds.yummyanime;
        if(externalId) counts.set(externalId,(counts.get(externalId)||0)+1);
      }
      const duplicateIds=new Set([...counts].filter(([,count])=>count>1).map(([id])=>id));
      const operations=items.flatMap(item=>{
        const externalId=item.anime.externalIds.yummyanime;
        if(!externalId||!item.entry||duplicateIds.has(externalId)){skipped++;return [];}
        const listId=mapping[item.entry.status];
        return [
          ...(listId?[{externalId,kind:"list" as const,listId:Number(listId)}]:[]),
          ...(item.entry.favorite?[{externalId,kind:"favorite" as const,favorite:true}]:[]),
        ];
      });
      const result=await runConfirmedTrackerWrites(operations,async operation=>{
        if(operation.kind==="list") await yummyTrackerApi.setList(operation.externalId,operation.listId!);
        else await yummyTrackerApi.setFavorite(operation.externalId,Boolean(operation.favorite));
      });
      setMessage(fmt("yummySyncSummary", { succeeded: result.succeeded.length, skipped, failure: result.failed ? fmt("yummySyncStopped", { id: result.failed.externalId ?? "", error: result.error ?? "" }) : result.cancelled ? tr("operationCancelled") : "" }));
    }catch(e){setError(e instanceof Error?e.message:tr("yummySyncFailed"));}
    finally{setBusy(false);}
  }
  async function disconnect(){
    setBusy(true);setError("");setMessage("");
    try{await yummyTrackerApi.logout();setStatus({...status!,connected:false,username:null});setLists([]);setMessage(tr("yummyAccountDisconnected"));}
    catch(e){setError(e instanceof Error?e.message:tr("yummyDisconnectFailed"));}
    finally{setBusy(false);}
  }
  return <div className="streaming-provider-list">
    <article className="integration-provider streaming-provider-row streaming-tracker-provider" data-provider="yummyanime">
      <div className="integration-provider-mark integration-provider-mark--yummyanime" aria-hidden="true"><span>YA</span></div>
      <div className="integration-provider-info">
        <h3>YummyAnime</h3>
        <p>{status?.connected?fmt("connectedAccount", { username: status.username || tr("user") }):tr("yummyApiAuthorization")}{!status?.configured?" " + tr("yummyTokenMissing"):""}</p>
      </div>
      <div className={"integration-state "+(status?.connected?"connected":"")}>
        {!status?tr("checking"):status.connected?tr("connected"):status.configured?tr("notConnected"):tr("notConfigured")}
      </div>
      {status?.connected ? <div className="streaming-provider-actions">
        <button className="add-button" disabled={busy} onClick={()=>void importList()}>{busy?tr("pleaseWait"):tr("importList")}</button>
        <button className="secondary-button" disabled={busy||options.length===0} onClick={()=>void syncStatuses()}>{tr("syncNow")}</button>
        <button className="secondary-button" disabled={busy} onClick={()=>void disconnect()}>{tr("disconnect")}</button>
      </div> : <div className="streaming-provider-actions">
        <button className="add-button" disabled={busy||!status?.configured||!login.trim()||!password} onClick={()=>void connect()}>{busy?tr("connecting"):tr("connect")}</button>
      </div>}
    </article>
    {status?.connected && <div className="streaming-provider-expanded">
      <p>{fmt("yummyImportProgressNote", { count: importCount ?? tr("notChecked") })}</p>
      <div className="streaming-tracker-mapping">
        {STATUSES.map(value=><label key={value}>{tr(STATUS_KEYS[value])}
          <select value={mapping[value]||""} onChange={event=>setMapping(previous=>({...previous,[value]:event.target.value}))}>
            <option value="">{tr("doNotSend")}</option>
            {options.map(option=><option key={option.value} value={option.value} disabled={Object.entries(mapping).some(([mappedStatus,mappedId])=>mappedId===option.value&&mappedStatus!==value)}>{option.label}</option>)}
          </select>
        </label>)}
      </div>
      <p className="integration-security-note">{tr("yummySyncSafetyNote")}</p>
    </div>}
    {!status?.connected && <div className="streaming-provider-login">
      <input value={login} onChange={event=>setLogin(event.target.value)} placeholder={tr("yummyLogin")} autoComplete="username"/>
      <input value={password} onChange={event=>setPassword(event.target.value)} placeholder={tr("password")} type="password" autoComplete="current-password"/>
      <input value={captcha} onChange={event=>setCaptcha(event.target.value)} placeholder={tr("captchaAnswerPlaceholder")} autoComplete="off"/>
    </div>}
    {message&&<p className="streaming-provider-feedback" role="status">{message}</p>}
    {error&&<p className="error-message" role="alert">{error}</p>}
  </div>;
}
