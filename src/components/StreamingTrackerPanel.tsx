import { useEffect, useMemo, useRef, useState } from "react";
import type { AnimeIdentity, AnimeListEntry, AnimeStatus } from "../core/types.js";
import { normalizeYummyLists, yummyTrackerApi, type YummyAccountStatus } from "../services/streaming-tracker-api.js";
import { ProviderWriteQueueRunner, yummyAnimeProviderWriteQueue, type ProviderWriteJob } from "../services/durable-provider-write-queue.js";
import { buildYummySyncWritePlan } from "../services/yummyanime-sync-plan.js";

type LibraryRow = { anime: AnimeIdentity; entry: AnimeListEntry | undefined };
type NormalizedRow = { anime: AnimeIdentity; entry: AnimeListEntry };
const STATUSES: AnimeStatus[] = ["PLANNING","WATCHING","COMPLETED","ON_HOLD","DROPPED","REWATCHING"];
const STATUS_LABELS: Record<AnimeStatus,string> = {
  PLANNING:"Запланировано", WATCHING:"Смотрю", COMPLETED:"Просмотрено",
  ON_HOLD:"Отложено", DROPPED:"Брошено", REWATCHING:"Пересматриваю",
};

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

export function StreamingTrackerPanel({ items, onImport }: {
  items: LibraryRow[];
  onImport: (rows: NormalizedRow[]) => Promise<void>;
  /** Kept temporarily for compatibility with the previous Anixart file-import caller. */
  onImportAnixart: (file: File) => Promise<{ imported: number; skipped: number }>;
}) {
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
  const onImportRef=useRef(onImport);
  const yummyRunnerRef=useRef<ProviderWriteQueueRunner|null>(null);
  useEffect(()=>{onImportRef.current=onImport;},[onImport]);
  useEffect(()=>{
    const runner=new ProviderWriteQueueRunner(yummyAnimeProviderWriteQueue,async(job:ProviderWriteJob)=>{
      if(job.provider!=="yummyanime")throw new Error("Job belongs to another provider.");
      if(job.kind==="list")await yummyTrackerApi.setList(job.externalId,job.payload.listId!);
      else if(job.kind==="favorite")await yummyTrackerApi.setFavorite(job.externalId,job.payload.favorite!);
      else throw new Error("Unsupported YummyAnime write operation: "+job.kind);
      const snapshot=await yummyTrackerApi.lists();
      const verified=normalizeYummyLists(snapshot).find(row=>row.anime.externalIds.yummyanime===job.externalId);
      if(!verified)throw new Error("YummyAnime read-back did not return the updated title.");
      if(job.kind==="list"&&String(verified.entry.sourceMetadata?.yummyanimeListId??"")!==String(job.payload.listId)) {
        throw new Error("YummyAnime list change was not confirmed by read-back.");
      }
      if(job.kind==="favorite"&&(verified.entry.sourceMetadata?.favoriteKnown!==true||verified.entry.favorite!==job.payload.favorite)) {
        throw new Error("YummyAnime favorite change was not confirmed by read-back.");
      }
      await onImportRef.current(normalizeYummyLists(snapshot));
    });
    yummyRunnerRef.current=runner;
    void runner.start().catch(error=>setError(error instanceof Error?error.message:"Не удалось запустить очередь YummyAnime."));
    return ()=>{runner.stop();yummyRunnerRef.current=null;};
  },[]);

  const options=useMemo(()=>lists.flatMap(list=>{
    const id=String(list.id??""); const label=String(list.name??list.title??list.label??("Список "+id));
    return ["0","1","2","3","5"].includes(id)?[{value:id,label}]:[];
  }),[lists]);
  async function refresh(){
    const next=await yummyTrackerApi.status(); setStatus(next);
    if(next.connected){const payload=await yummyTrackerApi.lists();setLists(payload.lists);setImportCount(normalizeYummyLists(payload).length);}
  }
  useEffect(()=>{void refresh().catch(e=>setError(e instanceof Error?e.message:"Не удалось проверить YummyAnime."));},[]);
  async function connect(){
    setBusy(true);setError("");setMessage("");
    try{await yummyTrackerApi.login(login,password,captcha.trim()||undefined);setPassword("");setCaptcha("");await refresh();setMessage("Аккаунт YummyAnime подключён.");}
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
  async function syncStatuses(){
    setBusy(true);setError("");setMessage("");
    try{
      const payload=await yummyTrackerApi.lists();
      const remoteRows=normalizeYummyLists(payload);
      const numericMapping=Object.fromEntries(
        Object.entries(mapping).filter(([,value])=>value!=="").map(([key,value])=>[key,Number(value)])
      ) as Partial<Record<AnimeStatus,number>>;
      const plan=buildYummySyncWritePlan(items,remoteRows,numericMapping);
      if(plan.duplicateExternalIds.length){
        setMessage("Повторяющиеся YummyAnime ID пропущены: "+plan.duplicateExternalIds.slice(0,10).join(", "));
      }
      if(!plan.operations.length){
        const failedJobs=(await yummyAnimeProviderWriteQueue.list()).filter(job=>job.state==="failed");
        if(failedJobs.length&&window.confirm("Есть "+failedJobs.length+" неудачных операций YummyAnime. Повторить их с проверкой результата?")){
          await yummyAnimeProviderWriteQueue.retryFailed();
          await yummyRunnerRef.current?.wake();
        }
        await onImport(remoteRows);
        setMessage("Нет новых изменений. Базовый снимок обновлён. Пропущено записей: "+plan.skipped+
          (failedJobs.length?". Неудачные операции: "+failedJobs.length:"")+
          (plan.unmappedStatuses.length?". Не настроены статусы: "+plan.unmappedStatuses.map(value=>STATUS_LABELS[value]).join(", "):""));
        return;
      }
      const preview=plan.operations.slice(0,20).map(operation=>
        "• "+operation.title+" · "+(operation.kind==="list"?"список ID "+operation.listId:"избранное: "+(operation.favorite?"включить":"выключить"))
      ).join("\\n");
      const confirmed=window.confirm(
        "План синхронизации YummyAnime:\\n"+
        "Изменений для отправки: "+plan.operations.length+
        "\\nПропущено записей без однозначного ID: "+plan.skipped+
        (plan.unmappedStatuses.length?"\\nСтатусы без выбранного списка: "+plan.unmappedStatuses.map(value=>STATUS_LABELS[value]).join(", "):"")+
        "\\n\\n"+preview+(plan.operations.length>20?"\\n…и ещё "+(plan.operations.length-20):"")+
        "\\n\\nПрогресс и оценки остаются локальными: текущий capability contract не разрешает их запись. Продолжить?"
      );
      if(!confirmed){setMessage("Синхронизация отменена. Ничего не отправлено.");return;}
      const retriedFailed=await yummyAnimeProviderWriteQueue.retryFailed();
      for(const operation of plan.operations){
        await yummyAnimeProviderWriteQueue.enqueue(operation.kind==="list"
          ? {provider:"yummyanime",kind:"list",externalId:operation.externalId,payload:{listId:operation.listId}}
          : {provider:"yummyanime",kind:"favorite",externalId:operation.externalId,payload:{favorite:operation.favorite}});
      }
      await yummyRunnerRef.current?.wake();
      const jobs=await yummyAnimeProviderWriteQueue.list();
      const pending=jobs.filter(job=>job.state==="pending"||job.state==="processing").length;
      setMessage(
        "Добавлено в надёжную очередь: "+plan.operations.length+
        ". Повторно поставлено неудачных операций: "+retriedFailed+
        ". Ожидают выполнения/подтверждения: "+pending+
        ". Пропущено записей: "+plan.skipped+
        (plan.unmappedStatuses.length?". Не настроены статусы: "+plan.unmappedStatuses.map(value=>STATUS_LABELS[value]).join(", "):"")+
        ". Каждая операция будет проверена повторным чтением YummyAnime."
      );
    }catch(e){setError(e instanceof Error?e.message:"Не удалось синхронизировать список YummyAnime.");}
    finally{setBusy(false);}
  }
  async function disconnect(){
    setBusy(true);setError("");setMessage("");
    try{await yummyTrackerApi.logout();setStatus({...status!,connected:false,username:null});setLists([]);setMessage("Аккаунт отключён.");}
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
        <button className="secondary-button" disabled={busy||options.length===0} onClick={()=>void syncStatuses()}>Синхронизировать</button>
        <button className="secondary-button" disabled={busy} onClick={()=>void disconnect()}>Отключить</button>
      </div> : <div className="streaming-provider-actions">
        <button className="add-button" disabled={busy||!status?.configured||!login.trim()||!password} onClick={()=>void connect()}>{busy?"Подключение...":"Подключить"}</button>
      </div>}
    </article>
    {status?.connected && <div className="streaming-provider-expanded">
      <p>Распознано записей: {importCount??"не проверено"}. Импорт и запись выполняются через API. Прогресс эпизодов пока не подтверждён ответом аккаунтного API.</p>
      <div className="streaming-tracker-mapping">
        {STATUSES.map(value=><label key={value}>{STATUS_LABELS[value]}
          <select value={mapping[value]||""} onChange={event=>setMapping(previous=>({...previous,[value]:event.target.value}))}>
            <option value="">Не отправлять</option>
            {options.map(option=><option key={option.value} value={option.value} disabled={Object.entries(mapping).some(([mappedStatus,mappedId])=>mappedId===option.value&&mappedStatus!==value)}>{option.label}</option>)}
          </select>
        </label>)}
      </div>
      <p className="integration-security-note">Отправляются статусы по выбранной карте и добавление в избранное для тайтлов с точным YummyAnime ID. Снятие избранного, прогресс и оценка пока не синхронизируются.</p>
    </div>}
    {!status?.connected && <div className="streaming-provider-login">
      <input value={login} onChange={event=>setLogin(event.target.value)} placeholder="Логин YummyAnime" autoComplete="username"/>
      <input value={password} onChange={event=>setPassword(event.target.value)} placeholder="Пароль" type="password" autoComplete="current-password"/>
      <input value={captcha} onChange={event=>setCaptcha(event.target.value)} placeholder="Ответ hCaptcha, если запрошен" autoComplete="off"/>
    </div>}
    <UnavailableProviderRow id="animego" mark="AG" name="AnimeGO" detail="Каталог и просмотр доступны. Авторизация и управление списком через API пока не подтверждены."/>
    <UnavailableProviderRow id="anixart" mark="AX" name="Anixart" detail="Каталог доступен. Официальный API для сторонней синхронизации не опубликован; CSV/TXT импорт отключён по твоему требованию."/>
    {message&&<p className="streaming-provider-feedback" role="status">{message}</p>}
    {error&&<p className="error-message" role="alert">{error}</p>}
  </div>;
}
