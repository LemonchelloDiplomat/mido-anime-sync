import { useEffect, useMemo, useRef, useState } from "react";
import type { AnimeIdentity, AnimeListEntry, AnimeStatus } from "../core/types.js";
import { normalizeYummyLists, yummyTrackerApi, type YummyAccountStatus } from "../services/streaming-tracker-api.js";
import { ProviderWriteQueueRunner, yummyAnimeProviderWriteQueue, type ProviderWriteJob } from "../services/durable-provider-write-queue.js";
import { createStreamingTrackerSyncPlan } from "../services/streaming-tracker-sync.js";
import { buildProviderExportPayload } from "../services/provider-export-pipeline.js";
import { fetchAllYummyAnimeHistory } from "../services/yummyanime-api.js";
import { markYummyProgressUnknown, mergeYummyAccountEntries } from "../services/yummyanime.js";
import { withAccountSyncLock } from "../services/account-sync-lock.js";

type LibraryRow = { anime: AnimeIdentity; entry: AnimeListEntry | undefined };
type NormalizedRow = { anime: AnimeIdentity; entry: AnimeListEntry };
const STATUSES: AnimeStatus[] = ["PLANNING","WATCHING","COMPLETED","ON_HOLD","DROPPED","REWATCHING"];
const STATUS_LABELS: Record<AnimeStatus,string> = {
  PLANNING:"Запланировано", WATCHING:"Смотрю", COMPLETED:"Просмотрено",
  ON_HOLD:"Отложено", DROPPED:"Брошено", REWATCHING:"Пересматриваю",
};

export function StreamingTrackerPanel({ items, onImport, onGetSourceEntries, onApplyLocalUpdates }: {
  items: LibraryRow[];
  onImport: (rows: NormalizedRow[]) => Promise<void>;
  onGetSourceEntries: (animeId: string) => Promise<AnimeListEntry[]>;
  onApplyLocalUpdates: (entries: AnimeListEntry[]) => Promise<void>;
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
  const [failedWriteCount,setFailedWriteCount]=useState(0);
  const [importCount,setImportCount]=useState<number|null>(null);
  const onImportRef=useRef(onImport);
  const yummyRunnerRef=useRef<ProviderWriteQueueRunner|null>(null);
  const queueStartRequestedRef=useRef(false);
  useEffect(()=>{onImportRef.current=onImport;},[onImport]);
  useEffect(()=>{
    const runner=new ProviderWriteQueueRunner(yummyAnimeProviderWriteQueue,async(job:ProviderWriteJob)=>withAccountSyncLock(async()=>{
      if(job.provider!=="yummyanime")throw new Error("Job belongs to another provider.");
      let verifiedProgress:number|undefined;
      if(job.kind==="list")await yummyTrackerApi.setList(job.externalId,job.payload.listId!);
      else if(job.kind==="favorite")await yummyTrackerApi.setFavorite(job.externalId,job.payload.favorite!);
      else if(job.kind==="rating")await yummyTrackerApi.setRating(job.externalId,job.payload.rating??null);
      else if(job.kind==="progress"){
        const result=await yummyTrackerApi.syncProgress(job.externalId,job.payload.progress!);
        if(result.progress!==job.payload.progress)throw new Error("YummyAnime progress read-back did not match the requested episode count.");
        verifiedProgress=result.progress;
      }else throw new Error("Unsupported YummyAnime write operation: "+job.kind);
      const snapshot=await yummyTrackerApi.lists();
      const verified=normalizeYummyLists(snapshot).find(row=>row.anime.externalIds.yummyanime===job.externalId);
      if(!verified)throw new Error("YummyAnime read-back did not return the updated title.");
      if(job.kind==="list"&&String(verified.entry.sourceMetadata?.yummyanimeListId??"")!==String(job.payload.listId)) {
        throw new Error("YummyAnime list change was not confirmed by read-back.");
      }
      if(job.kind==="favorite"&&(verified.entry.sourceMetadata?.favoriteKnown!==true||verified.entry.favorite!==job.payload.favorite)) {
        throw new Error("YummyAnime favorite change was not confirmed by read-back.");
      }
      if(job.kind==="rating"){
        const expected=job.payload.rating===null?null:job.payload.rating!*10;
        if(expected===null ? verified.entry.score!==null&&verified.entry.sourceMetadata?.scoreKnown===true : verified.entry.score!==expected) {
          throw new Error("YummyAnime rating change was not confirmed by read-back.");
        }
      }
      const verifiedRow=verifiedProgress===undefined?verified:{
        ...verified,
        entry:{
          ...verified.entry,
          progress:verifiedProgress,
          updatedAt:new Date().toISOString(),
          sourceMetadata:{...verified.entry.sourceMetadata,progressKnown:true},
        },
      };
      await onImportRef.current([verifiedRow]);
    }),(jobs)=>setFailedWriteCount(jobs.filter(job=>job.state==="failed").length));
    yummyRunnerRef.current=runner;
    void yummyAnimeProviderWriteQueue.list().then(jobs=>
      setFailedWriteCount(jobs.filter(job=>job.state==="failed").length)
    ).catch(error=>setError(error instanceof Error?error.message:"Не удалось прочитать очередь YummyAnime."));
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
  async function performSyncStatuses(){
    setBusy(true);setError("");setMessage("");
    yummyRunnerRef.current?.stop();
    try{
      const [payload,historyResult]=await Promise.all([
        yummyTrackerApi.lists(),
        fetchAllYummyAnimeHistory().then(snapshot=>({ok:true as const,snapshot}),()=>({ok:false as const})),
      ]);
      const listRows=normalizeYummyLists(payload);
      const historySnapshot=historyResult.ok?historyResult.snapshot:null;
      const mergedRemoteEntries=historySnapshot
        ? mergeYummyAccountEntries(listRows.map(row=>row.entry),historySnapshot)
        : markYummyProgressUnknown(listRows.map(row=>row.entry));
      const remoteAnimeById=new Map<string,AnimeIdentity>([
        ...listRows.map(row=>[row.anime.id,row.anime] as const),
        ...(historySnapshot?.anime.map(anime=>[anime.id,anime] as const)??[]),
      ]);
      const remoteRows=mergedRemoteEntries.flatMap(entry=>{
        const anime=remoteAnimeById.get(entry.animeId);
        return anime?[{anime,entry}]:[];
      });
      const historyWarning=historySnapshot? "":"История просмотра YummyAnime недоступна. Прогресс не сравнивался и не будет перезаписан.";
      const localWithBaselines=await Promise.all(items.map(async item=>{
        const sourceEntries=await onGetSourceEntries(item.anime.id);
        const baseline=sourceEntries.find(source=>source.source==="yummyanime");
        return {
          anime:item.anime,
          ...(item.entry?{entry:item.entry}:{}),
          ...(baseline?{baseline}:{}),
        };
      }));
      const plan=createStreamingTrackerSyncPlan("yummyanime",localWithBaselines,remoteRows,{conflictPolicy:"last-modified-wins"});
      const localById=new Map(localWithBaselines.map(item=>[item.anime.id,item]));
      const operations:Array<
        | {externalId:string;kind:"list";listId:number;animeId:string;title:string}
        | {externalId:string;kind:"favorite";favorite:boolean;animeId:string;title:string}
        | {externalId:string;kind:"progress";progress:number;animeId:string;title:string}
        | {externalId:string;kind:"rating";rating:number|null;animeId:string;title:string}
      >=[];
      const unmappedStatuses=new Set<AnimeStatus>();
      const remoteMissingWithBaseline:Array<{externalId:string;title:string}>=[];
      const titleFor=(anime:AnimeIdentity)=>anime.titles.english||anime.titles.romaji||anime.titles.native||anime.id;

      for(const change of plan.remoteUpdates){
        const localAnime=localById.get(change.animeId)?.anime;
        if(!localAnime)continue;
        const exportable=buildProviderExportPayload("yummyanime",change.externalId,change.entry);
        for(const field of change.fields){
          if(field==="status"&&exportable.fields.status){
            const listId=mapping[exportable.fields.status];
            if(listId==="")unmappedStatuses.add(exportable.fields.status);
            else if(listId!==undefined)operations.push({
              externalId:change.externalId,kind:"list",listId:Number(listId),
              animeId:change.animeId,title:titleFor(localAnime),
            });
          }else if(field==="favorite"&&typeof exportable.fields.favorite==="boolean"){
            operations.push({
              externalId:change.externalId,kind:"favorite",favorite:exportable.fields.favorite,
              animeId:change.animeId,title:titleFor(localAnime),
            });
          }else if(field==="progress"&&typeof exportable.fields.progress==="number"){
            operations.push({
              externalId:change.externalId,kind:"progress",progress:exportable.fields.progress,
              animeId:change.animeId,title:titleFor(localAnime),
            });
          }else if(field==="score"&&exportable.fields.score!==undefined){
            const score=exportable.fields.score;
            operations.push({
              externalId:change.externalId,kind:"rating",
              rating:score===null||score<=0?null:Math.max(1,Math.min(10,Math.round(score/10))),
              animeId:change.animeId,title:titleFor(localAnime),
            });
          }
        }
      }

      // A local title with a known YummyAnime ID but no remote row is a create candidate.
      // The adapter supports status, episode-count progress, rating and favorite writes.
      for(const anime of plan.unmatchedLocal){
        const local=localById.get(anime.id);
        if(!local?.entry)continue;
        // A previous source baseline proves this title was on YummyAnime.
        // Its absence may be a remote deletion or an incomplete API response;
        // never recreate it automatically or advance its baseline.
        if(local.baseline){
          remoteMissingWithBaseline.push({externalId:anime.externalIds.yummyanime!,title:titleFor(anime)});
          continue;
        }
        const externalId=anime.externalIds.yummyanime;
        if(!externalId)continue;
        const exportable=buildProviderExportPayload("yummyanime",externalId,local.entry);
        if(exportable.fields.status){
          const listId=mapping[exportable.fields.status];
          if(listId==="")unmappedStatuses.add(exportable.fields.status);
          else if(listId!==undefined)operations.push({
            externalId,kind:"list",listId:Number(listId),animeId:anime.id,title:titleFor(anime),
          });
        }
        if(exportable.fields.favorite===true)operations.push({
          externalId,kind:"favorite",favorite:true,animeId:anime.id,title:titleFor(anime),
        });
        if(typeof exportable.fields.progress==="number"&&exportable.fields.progress>0)operations.push({
          externalId,kind:"progress",progress:exportable.fields.progress,animeId:anime.id,title:titleFor(anime),
        });
        if(typeof exportable.fields.score==="number"&&exportable.fields.score>0)operations.push({
          externalId,kind:"rating",rating:Math.max(1,Math.min(10,Math.round(exportable.fields.score/10))),
          animeId:anime.id,title:titleFor(anime),
        });
      }

      const listExternalIds=new Set(listRows.map(row=>row.anime.externalIds.yummyanime).filter((id):id is string=>Boolean(id)));
      const safeRemoteRows=remoteRows.flatMap(row=>{
        const externalId=row.anime.externalIds.yummyanime;
        const local=localWithBaselines.find(item=>item.anime.externalIds.yummyanime===externalId);
        // Watch-history-only titles may update an existing local entry, but must
        // never create personal-library membership by themselves.
        if(!listExternalIds.has(externalId??"")&&!local)return [];
        if(!local)return [row];
        const rowConflicts=plan.conflicts.filter(conflict=>conflict.animeId===local.anime.id);
        if(!rowConflicts.length)return [row];
        const preserved={...row.entry} as AnimeListEntry;
        const sourceMetadata={...row.entry.sourceMetadata};
        for(const conflict of rowConflicts){
          const field=conflict.field;
          const knownKey=field+"Known";
          if(local.baseline){
            (preserved as unknown as Record<string,unknown>)[field]=local.baseline[field];
            sourceMetadata[knownKey]=local.baseline.sourceMetadata?.[knownKey] as boolean|undefined;
          }else{
            sourceMetadata[knownKey]=false;
          }
        }
        return [{...row,entry:{...preserved,sourceMetadata}}];
      });
      const unmatchedRemoteListCount=listRows.filter(row=>
        !localWithBaselines.some(item=>item.anime.externalIds.yummyanime===row.anime.externalIds.yummyanime)
      ).length;
      const localUpdates=plan.localUpdates.map(change=>({...change.entry,source:"local" as const}));
      // If YummyAnime is newer, discard stale queued local writes for those
      // exact fields so a delayed retry cannot overwrite the accepted remote value.
      for(const change of plan.localUpdates){
        const externalId=localById.get(change.animeId)?.anime.externalIds.yummyanime;
        if(!externalId)continue;
        for(const field of change.fields){
          const kind=field==="status"?"list":field==="favorite"?"favorite":field==="progress"?"progress":"rating";
          await yummyAnimeProviderWriteQueue.removeUnsent("yummyanime",externalId,kind);
        }
      }
      // A previously synced title missing from the latest list is not recreated
      // automatically; cancel stale queued writes until the remote state is known again.
      for(const missing of remoteMissingWithBaseline){
        for(const kind of ["list","favorite","progress","rating"] as const){
          await yummyAnimeProviderWriteQueue.removeUnsent("yummyanime",missing.externalId,kind);
        }
      }
      const conflictPreview=plan.conflicts.slice(0,10).map(conflict=>
        "• "+(localById.get(conflict.animeId)?.anime.titles.english??conflict.animeId)+
        " · "+conflict.field+": local="+String(conflict.localValue)+", YummyAnime="+String(conflict.remoteValue)
      ).join("\\n");
      const unsupportedSummary=plan.unsupportedLocalChanges.reduce((count,change)=>count+change.fields.length,0);
      const preview=operations.slice(0,20).map(operation=>
        "• "+operation.title+" · "+
        (operation.kind==="list"?"список ID "+operation.listId:
          operation.kind==="favorite"?"избранное: "+(operation.favorite?"включить":"выключить"):
          operation.kind==="progress"?"прогресс: "+operation.progress:
          "оценка: "+(operation.rating??"удалить"))
      ).join("\\n");

      if(!operations.length&&!localUpdates.length&&!unmatchedRemoteListCount){
        if(plan.conflicts.length){
          await onImport(safeRemoteRows);
          setMessage("Обнаружены конфликты, они оставлены без изменений.\\n"+conflictPreview+
            (plan.conflicts.length>10?"\\n…и ещё "+(plan.conflicts.length-10):""));
          return;
        }
        await onImport(safeRemoteRows);
        queueStartRequestedRef.current=true;
        setMessage("Изменений нет. Базовый снимок YummyAnime обновлён."+
          (unsupportedSummary?". Локально сохранены неподдерживаемые изменения: "+unsupportedSummary:"")+
          (remoteMissingWithBaseline.length?". Записей, отсутствующих на сервисе при наличии прежнего снимка, оставлено локально без автоматического восстановления: "+remoteMissingWithBaseline.length:"")+
          (historyWarning?"\\n"+historyWarning:""));
        return;
      }

      const confirmed=window.confirm(
        "План двусторонней синхронизации YummyAnime:\\n"+
        "Изменений локально из сервиса: "+localUpdates.length+
        "\\nИзменений для отправки: "+operations.length+
        "\\nНовых удалённых записей для импорта: "+unmatchedRemoteListCount+
        "\\nЛокальных записей с прежним снимком, отсутствующих на сервисе (не восстанавливаются автоматически): "+remoteMissingWithBaseline.length+
        "\\nКонфликтных полей (будут пропущены): "+plan.conflicts.length+
        "\\nЛокальных полей без поддержки записи: "+unsupportedSummary+
        (unmappedStatuses.size?"\\nСтатусы без сопоставленного списка: "+[...unmappedStatuses].map(value=>STATUS_LABELS[value]).join(", "):"")+
        "\\n\\n"+preview+(operations.length>20?"\\n…и ещё "+(operations.length-20):"")+
        (plan.conflicts.length?"\\n\\nКонфликты:\\n"+conflictPreview:"")+
        "\\n\\nПрогресс синхронизируется по истории эпизодов, оценки преобразуются в шкалу 1–10."+(historyWarning?"\\n"+historyWarning:"")+"\\nПродолжить?"
      );
      if(!confirmed){setMessage("Синхронизация отменена. Ничего не изменено.");return;}

      // Persist the current remote baseline for non-conflicting titles only.
      // Conflicting rows retain their previous baseline until explicit resolution.
      await onImport(safeRemoteRows);
      if(localUpdates.length)await onApplyLocalUpdates(localUpdates);
      if(plan.conflicts.length===0)queueStartRequestedRef.current=true;

      for(const operation of operations){
        const job=operation.kind==="list"
          ? {provider:"yummyanime" as const,kind:"list" as const,externalId:operation.externalId,payload:{listId:operation.listId}}
          : operation.kind==="favorite"
            ? {provider:"yummyanime" as const,kind:"favorite" as const,externalId:operation.externalId,payload:{favorite:operation.favorite}}
            : operation.kind==="progress"
              ? {provider:"yummyanime" as const,kind:"progress" as const,externalId:operation.externalId,payload:{progress:operation.progress}}
              : {provider:"yummyanime" as const,kind:"rating" as const,externalId:operation.externalId,payload:{rating:operation.rating}};
        await yummyAnimeProviderWriteQueue.enqueue(job);
      }
      const jobs=await yummyAnimeProviderWriteQueue.list();
      const pending=jobs.filter(job=>job.state==="pending"||job.state==="processing").length;
      setMessage(
        "Локально применено: "+localUpdates.length+
        ". Добавлено в надёжную очередь: "+operations.length+
        ". Ожидают выполнения/подтверждения: "+pending+
        ". Конфликтов оставлено без изменений: "+plan.conflicts.length+
        ". Отсутствующих на сервисе записей с прежним снимком сохранено локально: "+remoteMissingWithBaseline.length+
        ". Неподдерживаемых локальных изменений: "+unsupportedSummary+
        (unmappedStatuses.size?". Не настроены статусы: "+[...unmappedStatuses].map(value=>STATUS_LABELS[value]).join(", "):"")+
        ". Прогресс и оценки подтверждаются отдельной проверкой YummyAnime; остальные поля проверяются повторным чтением списка."+(historyWarning?"\\n"+historyWarning:"")
      );
    }catch(e){setError(e instanceof Error?e.message:"Не удалось синхронизировать список YummyAnime.");}
    finally{setBusy(false);}
  }
  async function syncStatuses(){
    try{
      await withAccountSyncLock(performSyncStatuses);
      if(queueStartRequestedRef.current){
        queueStartRequestedRef.current=false;
        await yummyAnimeProviderWriteQueue.retryFailed();
        await yummyRunnerRef.current?.start();
        await yummyRunnerRef.current?.wake();
      }
    }catch(e){
      setError(e instanceof Error?e.message:"Не удалось получить блокировку синхронизации.");
    }
  }
  async function retryFailedWrites(){
    if(failedWriteCount===0||busy)return;
    await syncStatuses();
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
      <p>Распознано записей: {importCount??"не проверено"}. Статусы, прогресс эпизодов, оценки и избранное сверяются с аккаунтом. Прогресс использует отдельную историю просмотра.</p>
      <div className="streaming-tracker-mapping">
        {STATUSES.map(value=><label key={value}>{STATUS_LABELS[value]}
          <select value={mapping[value]||""} onChange={event=>setMapping(previous=>({...previous,[value]:event.target.value}))}>
            <option value="">Не отправлять</option>
            {options.map(option=><option key={option.value} value={option.value} disabled={Object.entries(mapping).some(([mappedStatus,mappedId])=>mappedId===option.value&&mappedStatus!==value)}>{option.label}</option>)}
          </select>
        </label>)}
      </div>
      <p className="integration-security-note">Синхронизируются статусы по выбранной карте, прогресс эпизодов, оценки и включение/снятие избранного для тайтлов с точным YummyAnime ID. Удаление записи из аккаунта пока не поддерживается.</p>
      {failedWriteCount>0&&<div className="native-account-actions">
        <small role="alert">Не удалось выполнить операций: {failedWriteCount}. Они сохранены и не будут потеряны.</small>
        <button className="secondary-button" disabled={busy} onClick={()=>void retryFailedWrites()}>{busy?"Повторяем...":"Повторить неудачные операции"}</button>
      </div>}
    </div>}
    {!status?.connected && <div className="streaming-provider-login">
      <input value={login} onChange={event=>setLogin(event.target.value)} placeholder="Логин YummyAnime" autoComplete="username"/>
      <input value={password} onChange={event=>setPassword(event.target.value)} placeholder="Пароль" type="password" autoComplete="current-password"/>
      <input value={captcha} onChange={event=>setCaptcha(event.target.value)} placeholder="Ответ hCaptcha, если запрошен" autoComplete="off"/>
    </div>}
    {message&&<p className="streaming-provider-feedback" role="status">{message}</p>}
    {error&&<p className="error-message" role="alert">{error}</p>}
  </div>;
}
