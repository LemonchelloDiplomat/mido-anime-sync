import type { AnimeIdentity, AnimeListEntry } from "../core/types.js";
import type { StreamingProviderId } from "./streaming-provider.js";
import { normalizeYummyLists, yummyTrackerApi } from "./streaming-tracker-api.js";
import { updateYummyAnimeProgress, updateYummyAnimeRating } from "./yummyanime-api.js";

export interface StreamingTrackerCapabilities {
  accountConnection: boolean; listImport: boolean; listStatusWrite: boolean;
  progressWrite: boolean; scoreWrite: boolean; favoriteWrite: boolean; reason?: string;
}
export interface StreamingTrackerAccountAdapter {
  readonly id: StreamingProviderId; readonly capabilities: StreamingTrackerCapabilities;
  connect(login: string, password: string): Promise<void>; disconnect(): Promise<void>;
  isConnected(): Promise<boolean>;
  importList(): Promise<Array<{ anime: AnimeIdentity; entry: AnimeListEntry }>>;
  setStatusList?(externalId: string, listId: number): Promise<void>;
  setFavorite?(externalId: string, favorite: boolean): Promise<void>;
  setRating?(externalId: string, rating: number | null): Promise<void>;
  setProgress?(videoId: string, time: number, duration: number): Promise<void>;
}
const CAPABILITIES: Record<StreamingProviderId, StreamingTrackerCapabilities> = {
  yummyanime: {
    accountConnection:true,listImport:true,listStatusWrite:true,progressWrite:true,scoreWrite:true,favoriteWrite:true,
    reason:"Статус, оценка и избранное доступны для записи. Прогресс требует реального video ID, длительности и позиции воспроизведения.",
  },
  animego: {
    accountConnection:false,listImport:false,listStatusWrite:false,progressWrite:false,scoreWrite:false,favoriteWrite:false,
    reason:"Публичный стабильный API аккаунта не подтверждён. Расширение передаёт события просмотра, но не синхронизирует списки аккаунта.",
  },
  anixart: {
    accountConnection:false,listImport:false,listStatusWrite:false,progressWrite:false,scoreWrite:false,favoriteWrite:false,
    reason:"Нативный StreamingAccountManager уже поддерживает мобильный API-вход и диагностическое чтение списков. Этот отдельный legacy tracker registry пока не подключён к Anixart; запись и импорт в библиотеку отключены.",
  },
};
export function getStreamingTrackerCapabilities(provider:StreamingProviderId):StreamingTrackerCapabilities{return{...CAPABILITIES[provider]};}
export const streamingTrackerRegistry:Record<StreamingProviderId,StreamingTrackerAccountAdapter>={
 yummyanime:{
  id:"yummyanime",capabilities:CAPABILITIES.yummyanime,
  async connect(login,password){await yummyTrackerApi.login(login,password);},
  async disconnect(){await yummyTrackerApi.logout();},
  async isConnected(){return(await yummyTrackerApi.status()).connected;},
  async importList(){return normalizeYummyLists(await yummyTrackerApi.lists());},
  async setStatusList(externalId,listId){await yummyTrackerApi.setList(externalId,listId);},
  async setFavorite(externalId,favorite){await yummyTrackerApi.setFavorite(externalId,favorite);},
  async setRating(externalId,rating){await updateYummyAnimeRating(externalId,rating);},
  async setProgress(videoId,time,duration){await updateYummyAnimeProgress(videoId,time,duration);},
 },
 animego:{
  id:"animego",capabilities:CAPABILITIES.animego,
  async connect(){throw new Error(CAPABILITIES.animego.reason);},
  async disconnect(){throw new Error("AnimeGO account integration is not enabled.");},
  async isConnected(){return false;},
  async importList(){throw new Error(CAPABILITIES.animego.reason);},
 },
 anixart:{
  id:"anixart",capabilities:CAPABILITIES.anixart,
  async connect(){throw new Error(CAPABILITIES.anixart.reason);},
  async disconnect(){throw new Error("Anixart account integration is not enabled.");},
  async isConnected(){return false;},
  async importList(){throw new Error(CAPABILITIES.anixart.reason);},
 },
};
