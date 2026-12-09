import { normalizeChannelName, slugifyChannelKey } from '../domain/channelNormalizer';
import { MAX_LEN, QUALITY_RANK } from '../domain/constants';
import { computeFailoverImpact } from '../domain/playbackResolver';
import { buildServerApiEndpoints } from '../domain/qamarManifestBuilder';
import { normalizeUpstreamUrl, type ParsedServerInput } from '../domain/serverImportParser';
import type {
  ChannelRecord,
  ChannelStreamRecord,
  FailoverEventRecord,
  ParsedPlaylistItem,
  ParsedSeriesItem,
  ParsedVodItem,
  SeriesItemRecord,
  ServerRecord,
  ServerType,
  StreamQuality,
  TombstoneKind,
  TombstoneRecord,
  VodItemRecord,
} from '../domain/types';

const DB_NAME = 'StreamCoreCatalogDB';
const DB_VERSION = 1;

const STORES = {
  SERVERS: 'servers',
  CHANNELS: 'channels',
  STREAMS: 'streams',
  VOD: 'vod_items',
  SERIES: 'series_items',
  TOMBSTONES: 'tombstones',
  FAILOVERS: 'failover_events',
  META: 'meta',
} as const;

export interface CatalogMeta {
  key: 'manifest_meta';
  version: number;
  updatedAt: string;
  lastPublishedAt: string | null;
  lastPublishedVersion: number | null;
  lastPublishedUrl: string | null;
}

const DEFAULT_META: CatalogMeta = {
  key: 'manifest_meta',
  version: 1,
  updatedAt: new Date().toISOString(),
  lastPublishedAt: null,
  lastPublishedVersion: null,
  lastPublishedUrl: null,
};

const memoryFallback = new Map<string, Map<string, unknown>>();
for (const name of Object.values(STORES)) {
  memoryFallback.set(name, new Map());
}
memoryFallback.get(STORES.META)!.set('manifest_meta', { ...DEFAULT_META });

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCatalogDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORES.SERVERS)) {
          db.createObjectStore(STORES.SERVERS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.CHANNELS)) {
          db.createObjectStore(STORES.CHANNELS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.STREAMS)) {
          db.createObjectStore(STORES.STREAMS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.VOD)) {
          db.createObjectStore(STORES.VOD, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.SERIES)) {
          db.createObjectStore(STORES.SERIES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.TOMBSTONES)) {
          db.createObjectStore(STORES.TOMBSTONES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.FAILOVERS)) {
          db.createObjectStore(STORES.FAILOVERS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORES.META)) {
          db.createObjectStore(STORES.META, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

async function readAll<T>(storeName: string): Promise<T[]> {
  const db = await openCatalogDb();
  if (!db) {
    return Array.from(memoryFallback.get(storeName)?.values() || []) as T[];
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

async function readByKey<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openCatalogDb();
  if (!db) {
    return (memoryFallback.get(storeName)?.get(key) as T) || null;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(key);
    req.onsuccess = () => resolve((req.result as T) || null);
    req.onerror = () => reject(req.error);
  });
}

async function putMany<T extends object>(storeName: string, items: T[]): Promise<void> {
  if (items.length === 0) return;
  const db = await openCatalogDb();
  if (!db) {
    const map = memoryFallback.get(storeName)!;
    for (const item of items) {
      const k = String((item as Record<string, unknown>).id ?? (item as Record<string, unknown>).key ?? '');
      if (k) map.set(k, item);
    }
    return;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    for (const item of items) {
      store.put(item);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteKeys(storeName: string, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const db = await openCatalogDb();
  if (!db) {
    const map = memoryFallback.get(storeName)!;
    for (const k of keys) map.delete(k);
    return;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    for (const key of keys) {
      store.delete(key);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function emitCatalogChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('streamcore:catalog-changed'));
  }
}

export async function getCatalogMeta(): Promise<CatalogMeta> {
  const existing = await readByKey<CatalogMeta>(STORES.META, 'manifest_meta');
  if (existing) return existing;
  const initial: CatalogMeta = {
    ...DEFAULT_META,
    updatedAt: new Date().toISOString(),
  };
  await putMany(STORES.META, [initial]);
  return initial;
}

export async function bumpCatalogVersion(): Promise<CatalogMeta> {
  const current = await getCatalogMeta();
  const next: CatalogMeta = {
    ...current,
    version: current.version + 1,
    updatedAt: new Date().toISOString(),
  };
  await putMany(STORES.META, [next]);
  emitCatalogChanged();
  return next;
}

export async function markCatalogPublished(params: {
  version: number;
  publishedUrl: string;
}): Promise<CatalogMeta> {
  const current = await getCatalogMeta();
  const next: CatalogMeta = {
    ...current,
    lastPublishedAt: new Date().toISOString(),
    lastPublishedVersion: params.version,
    lastPublishedUrl: params.publishedUrl,
  };
  await putMany(STORES.META, [next]);
  emitCatalogChanged();
  return next;
}

async function recordTombstones(
  entries: Array<{ id: string; kind: TombstoneKind; serverId: string }>
): Promise<void> {
  if (entries.length === 0) return;
  const nowIso = new Date().toISOString();
  const records: TombstoneRecord[] = entries.map((e) => ({
    id: e.id,
    kind: e.kind,
    serverId: e.serverId,
    status: 'deleted',
    deletedAt: nowIso,
  }));
  await putMany(STORES.TOMBSTONES, records);
}

async function clearTombstones(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await deleteKeys(STORES.TOMBSTONES, ids);
}

export async function getAllTombstones(): Promise<TombstoneRecord[]> {
  const rows = await readAll<TombstoneRecord>(STORES.TOMBSTONES);
  return rows.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

export async function clearAllTombstones(): Promise<void> {
  const rows = await readAll<TombstoneRecord>(STORES.TOMBSTONES);
  await deleteKeys(
    STORES.TOMBSTONES,
    rows.map((r) => r.id)
  );
  await bumpCatalogVersion();
}

function makeDeterministicHash(seed: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function makeStreamId(
  channelId: string,
  serverId: string,
  streamUrl: string
): string {
  const hex = makeDeterministicHash(`${channelId}|${serverId}|${streamUrl}`);
  return `st_${serverId.slice(0, 20)}_${hex}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function makeVodId(serverId: string, streamUrl: string): string {
  const hex = makeDeterministicHash(`vod|${serverId}|${streamUrl}`);
  return `vod_${serverId.slice(0, 20)}_${hex}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function makeSeriesId(serverId: string, seriesId: string): string {
  const hex = makeDeterministicHash(`ser|${serverId}|${seriesId}`);
  return `ser_${serverId.slice(0, 20)}_${hex}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

// ---------- SERVERS ----------

export async function listCatalogServers(): Promise<ServerRecord[]> {
  const rows = await readAll<ServerRecord>(STORES.SERVERS);
  return rows.sort((a, b) => a.priority - b.priority);
}

export async function saveCatalogServer(params: {
  id: string;
  name: string;
  baseUrl: string;
  m3uUrl?: string;
  username: string;
  password: string;
  type: ServerType;
  priority: number;
  isActive: boolean;
  isNew: boolean;
}): Promise<ServerRecord> {
  const id = params.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_LEN.id);
  if (!id) throw new Error('معرف السيرفر غير صالح.');

  const cleanBase = normalizeUpstreamUrl(params.baseUrl).replace(/\/+$/, '');
  let fallbackName = 'سيرفر IPTV';
  try {
    const host = new URL(cleanBase).hostname;
    fallbackName = params.username.trim()
      ? `${host} (${params.username.trim()})`
      : host;
  } catch {
    fallbackName = params.username.trim() || 'سيرفر IPTV';
  }
  const finalName = (params.name.trim() || fallbackName).slice(0, MAX_LEN.name);
  const existing = await readByKey<ServerRecord>(STORES.SERVERS, id);
  const nowIso = new Date().toISOString();

  const next: ServerRecord = {
    id,
    name: finalName,
    baseUrl: cleanBase.slice(0, MAX_LEN.url),
    m3uUrl: params.m3uUrl?.trim()
      ? normalizeUpstreamUrl(params.m3uUrl).slice(0, MAX_LEN.url)
      : undefined,
    username: params.username.trim().slice(0, MAX_LEN.username),
    password: params.password.trim().slice(0, MAX_LEN.password),
    type: params.type,
    priority: Math.max(1, Math.min(1000, Math.round(params.priority))),
    isActive: Boolean(params.isActive),
    lastSyncAt: existing?.lastSyncAt ?? null,
    lastStatus: existing?.lastStatus ?? 'idle',
    lastError: existing?.lastError ?? null,
    failCount: existing?.failCount ?? 0,
    tempDisabledUntil: existing?.tempDisabledUntil ?? null,
    channelCount: existing?.channelCount ?? 0,
    vodCount: existing?.vodCount ?? 0,
    seriesCount: existing?.seriesCount ?? 0,
    updatedAt: nowIso,
  };

  await putMany(STORES.SERVERS, [next]);
  await clearTombstones([id]);
  await bumpCatalogVersion();
  return next;
}

export async function saveManyCatalogServers(
  items: ParsedServerInput[]
): Promise<number> {
  if (items.length === 0) return 0;
  const nowIso = new Date().toISOString();
  const records: ServerRecord[] = [];
  const ids: string[] = [];

  for (const item of items) {
    const id = item.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_LEN.id);
    if (!id) continue;
    ids.push(id);
    records.push({
      id,
      name: item.name.trim().slice(0, MAX_LEN.name),
      baseUrl: normalizeUpstreamUrl(item.baseUrl).slice(0, MAX_LEN.url),
      m3uUrl: item.m3uUrl
        ? normalizeUpstreamUrl(item.m3uUrl).slice(0, MAX_LEN.url)
        : undefined,
      username: (item.username.trim() || 'user').slice(0, MAX_LEN.username),
      password: (item.password.trim() || 'pass').slice(0, MAX_LEN.password),
      type: item.type,
      priority: Math.max(1, Math.min(1000, Math.round(item.priority))),
      isActive: true,
      lastSyncAt: null,
      lastStatus: 'idle',
      lastError: null,
      failCount: 0,
      tempDisabledUntil: null,
      channelCount: 0,
      vodCount: 0,
      seriesCount: 0,
      updatedAt: nowIso,
    });
  }

  await putMany(STORES.SERVERS, records);
  await clearTombstones(ids);
  await bumpCatalogVersion();
  return records.length;
}

export async function resetCatalogServerHealth(serverId: string): Promise<void> {
  const existing = await readByKey<ServerRecord>(STORES.SERVERS, serverId);
  if (!existing) return;
  await putMany(STORES.SERVERS, [
    {
      ...existing,
      failCount: 0,
      tempDisabledUntil: null,
      lastStatus: 'online',
      lastError: null,
      updatedAt: new Date().toISOString(),
    },
  ]);
  await bumpCatalogVersion();
}

export async function markCatalogServerSyncError(
  serverId: string,
  errorMsg: string
): Promise<void> {
  const existing = await readByKey<ServerRecord>(STORES.SERVERS, serverId);
  if (!existing) return;
  await putMany(STORES.SERVERS, [
    {
      ...existing,
      lastStatus: 'error',
      lastError: errorMsg.slice(0, MAX_LEN.reason),
      updatedAt: new Date().toISOString(),
    },
  ]);
  emitCatalogChanged();
}

/**
 * Full server wipe: removes server record (credentials/URL), all its streams, VOD, Series,
 * orphaned channels, and writes explicit tombstones for deletedServerIds + deletedItemIds.
 */
export async function deleteCatalogServerFull(serverId: string): Promise<{
  deletedStreams: number;
  deletedVod: number;
  deletedSeries: number;
  deletedChannels: number;
}> {
  const [allStreams, allVod, allSeries] = await Promise.all([
    readAll<ChannelStreamRecord>(STORES.STREAMS),
    readAll<VodItemRecord>(STORES.VOD),
    readAll<SeriesItemRecord>(STORES.SERIES),
  ]);

  const srvStreams = allStreams.filter((st) => st.serverId === serverId);
  const srvVod = allVod.filter((v) => v.serverId === serverId);
  const srvSeries = allSeries.filter((s) => s.serverId === serverId);

  const affectedChannelIds = new Set(srvStreams.map((st) => st.channelId));
  const remainingReferencedChannels = new Set(
    allStreams
      .filter((st) => st.serverId !== serverId)
      .map((st) => st.channelId)
  );
  const orphanChannelIds = Array.from(affectedChannelIds).filter(
    (chId) => !remainingReferencedChannels.has(chId)
  );

  await Promise.all([
    deleteKeys(STORES.SERVERS, [serverId]),
    deleteKeys(STORES.STREAMS, srvStreams.map((s) => s.id)),
    deleteKeys(STORES.VOD, srvVod.map((v) => v.id)),
    deleteKeys(STORES.SERIES, srvSeries.map((s) => s.id)),
    deleteKeys(STORES.CHANNELS, orphanChannelIds),
  ]);

  const tombstones: Array<{ id: string; kind: TombstoneKind; serverId: string }> = [
    { id: serverId, kind: 'server', serverId },
    ...orphanChannelIds.map((id) => ({
      id,
      kind: 'channel' as const,
      serverId,
    })),
    ...srvStreams.map((s) => ({ id: s.id, kind: 'stream' as const, serverId })),
    ...srvVod.map((v) => ({ id: v.id, kind: 'vod' as const, serverId })),
    ...srvSeries.map((s) => ({ id: s.id, kind: 'series' as const, serverId })),
  ];

  await recordTombstones(tombstones);
  await bumpCatalogVersion();

  return {
    deletedStreams: srvStreams.length,
    deletedVod: srvVod.length,
    deletedSeries: srvSeries.length,
    deletedChannels: orphanChannelIds.length,
  };
}

export async function deleteCatalogServerContentOnly(serverId: string): Promise<{
  deletedStreams: number;
  deletedVod: number;
  deletedSeries: number;
  deletedChannels: number;
}> {
  const [allStreams, allVod, allSeries, server] = await Promise.all([
    readAll<ChannelStreamRecord>(STORES.STREAMS),
    readAll<VodItemRecord>(STORES.VOD),
    readAll<SeriesItemRecord>(STORES.SERIES),
    readByKey<ServerRecord>(STORES.SERVERS, serverId),
  ]);

  const srvStreams = allStreams.filter((st) => st.serverId === serverId);
  const srvVod = allVod.filter((v) => v.serverId === serverId);
  const srvSeries = allSeries.filter((s) => s.serverId === serverId);

  const affectedChannelIds = new Set(srvStreams.map((st) => st.channelId));
  const remainingReferencedChannels = new Set(
    allStreams
      .filter((st) => st.serverId !== serverId)
      .map((st) => st.channelId)
  );
  const orphanChannelIds = Array.from(affectedChannelIds).filter(
    (chId) => !remainingReferencedChannels.has(chId)
  );

  await Promise.all([
    deleteKeys(STORES.STREAMS, srvStreams.map((s) => s.id)),
    deleteKeys(STORES.VOD, srvVod.map((v) => v.id)),
    deleteKeys(STORES.SERIES, srvSeries.map((s) => s.id)),
    deleteKeys(STORES.CHANNELS, orphanChannelIds),
  ]);

  if (server) {
    await putMany(STORES.SERVERS, [
      {
        ...server,
        channelCount: 0,
        vodCount: 0,
        seriesCount: 0,
        lastStatus: 'idle',
        lastError: null,
        updatedAt: new Date().toISOString(),
      },
    ]);
  }

  await recordTombstones([
    ...orphanChannelIds.map((id) => ({
      id,
      kind: 'channel' as const,
      serverId,
    })),
    ...srvStreams.map((s) => ({ id: s.id, kind: 'stream' as const, serverId })),
    ...srvVod.map((v) => ({ id: v.id, kind: 'vod' as const, serverId })),
    ...srvSeries.map((s) => ({ id: s.id, kind: 'series' as const, serverId })),
  ]);
  await bumpCatalogVersion();

  return {
    deletedStreams: srvStreams.length,
    deletedVod: srvVod.length,
    deletedSeries: srvSeries.length,
    deletedChannels: orphanChannelIds.length,
  };
}

// ---------- CHANNELS / STREAMS / VOD / SERIES ----------

export async function listCatalogChannels(maxRows = 15000): Promise<ChannelRecord[]> {
  const rows = await readAll<ChannelRecord>(STORES.CHANNELS);
  return rows.sort((a, b) => a.name.localeCompare(b.name)).slice(0, maxRows);
}

export async function listCatalogStreams(
  maxRows = 30000
): Promise<ChannelStreamRecord[]> {
  const rows = await readAll<ChannelStreamRecord>(STORES.STREAMS);
  return rows.slice(0, maxRows);
}

export async function listCatalogVod(
  maxRows = 20000,
  serverId?: string
): Promise<VodItemRecord[]> {
  const rows = await readAll<VodItemRecord>(STORES.VOD);
  const filtered = serverId ? rows.filter((v) => v.serverId === serverId) : rows;
  return filtered.slice(0, maxRows);
}

export async function listCatalogSeries(
  maxRows = 20000,
  serverId?: string
): Promise<SeriesItemRecord[]> {
  const rows = await readAll<SeriesItemRecord>(STORES.SERIES);
  const filtered = serverId ? rows.filter((s) => s.serverId === serverId) : rows;
  return filtered.slice(0, maxRows);
}

export async function listCatalogFailovers(
  maxRows = 150
): Promise<FailoverEventRecord[]> {
  const rows = await readAll<FailoverEventRecord>(STORES.FAILOVERS);
  return rows
    .sort((a, b) => b.reportedAt.localeCompare(a.reportedAt))
    .slice(0, maxRows);
}

export async function syncParsedLiveItemsToCatalog(params: {
  server: ServerRecord;
  items: ParsedPlaylistItem[];
  maxImport?: number;
}): Promise<{ channelsCount: number; streamsCount: number }> {
  const { server, items, maxImport = 15000 } = params;
  const bounded = items.slice(0, maxImport);
  const nowIso = new Date().toISOString();
  const cleanServerName = server.name.trim().slice(0, MAX_LEN.name) || server.id;

  const existingChannels = await readAll<ChannelRecord>(STORES.CHANNELS);
  const existingChannelMap = new Map(existingChannels.map((c) => [c.id, c]));

  const channelMap = new Map<string, ChannelRecord>();
  const streamMap = new Map<string, ChannelStreamRecord>();

  for (const item of bounded) {
    const channelId = slugifyChannelKey(item.normalizedKey).slice(0, MAX_LEN.id);
    if (!channelMap.has(channelId)) {
      const prev = existingChannelMap.get(channelId);
      channelMap.set(channelId, {
        id: channelId,
        name: prev?.name || item.cleanName.slice(0, MAX_LEN.name),
        normalizedKey: item.normalizedKey.slice(0, MAX_LEN.name),
        category: prev?.category || (item.category || 'عام').slice(0, MAX_LEN.category),
        logoUrl: prev?.logoUrl || (item.logoUrl || '').slice(0, MAX_LEN.url),
        preferredServerId: prev?.preferredServerId ?? null,
        isActive: prev?.isActive ?? true,
        updatedAt: nowIso,
      });
    }

    const streamId = makeStreamId(channelId, server.id, item.streamUrl).slice(
      0,
      MAX_LEN.id
    );
    if (!streamMap.has(streamId)) {
      const baseScore = 70 + QUALITY_RANK[item.quality] * 7;
      streamMap.set(streamId, {
        id: streamId,
        channelId,
        serverId: server.id,
        serverName: cleanServerName,
        streamUrl: item.streamUrl.slice(0, MAX_LEN.url),
        rawTitle: item.rawTitle.slice(0, 200),
        quality: item.quality,
        priorityScore: Math.min(100, baseScore),
        isHealthy: true,
        failCount: 0,
        tempDisabledUntil: null,
        lastError: null,
        lastCheckedAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  const channelList = Array.from(channelMap.values());
  const streamList = Array.from(streamMap.values());

  await Promise.all([
    putMany(STORES.CHANNELS, channelList),
    putMany(STORES.STREAMS, streamList),
    clearTombstones([
      ...channelList.map((c) => c.id),
      ...streamList.map((s) => s.id),
    ]),
  ]);

  const srv = await readByKey<ServerRecord>(STORES.SERVERS, server.id);
  if (srv) {
    const allSrvStreams = (await readAll<ChannelStreamRecord>(STORES.STREAMS)).filter(
      (s) => s.serverId === server.id
    );
    await putMany(STORES.SERVERS, [
      {
        ...srv,
        lastSyncAt: nowIso,
        lastStatus: 'online',
        lastError: null,
        channelCount: allSrvStreams.length,
        updatedAt: nowIso,
      },
    ]);
  }

  await bumpCatalogVersion();
  return {
    channelsCount: channelList.length,
    streamsCount: streamList.length,
  };
}

export async function syncVodItemsToCatalog(params: {
  server: ServerRecord;
  items: ParsedVodItem[];
  maxImport?: number;
}): Promise<number> {
  const { server, items, maxImport = 10000 } = params;
  if (items.length === 0) return 0;

  const bounded = items.slice(0, maxImport);
  const nowIso = new Date().toISOString();
  const cleanServerName = server.name.trim().slice(0, MAX_LEN.name) || server.id;
  const vodMap = new Map<string, VodItemRecord>();

  for (const item of bounded) {
    const id = makeVodId(server.id, item.streamUrl).slice(0, MAX_LEN.id);
    if (!vodMap.has(id)) {
      vodMap.set(id, {
        id,
        serverId: server.id,
        serverName: cleanServerName,
        name: item.name.trim().slice(0, 200),
        category: (item.category || 'أفلام ومكتبة').slice(0, MAX_LEN.category),
        logoUrl: (item.logoUrl || '').slice(0, MAX_LEN.url),
        streamUrl: item.streamUrl.slice(0, MAX_LEN.url),
        containerExtension: (item.containerExtension || 'mp4').slice(0, 20),
        updatedAt: nowIso,
      });
    }
  }

  const entries = Array.from(vodMap.values());
  await Promise.all([
    putMany(STORES.VOD, entries),
    clearTombstones(entries.map((e) => e.id)),
  ]);

  const srv = await readByKey<ServerRecord>(STORES.SERVERS, server.id);
  if (srv) {
    const count = (await readAll<VodItemRecord>(STORES.VOD)).filter(
      (v) => v.serverId === server.id
    ).length;
    await putMany(STORES.SERVERS, [
      {
        ...srv,
        lastSyncAt: nowIso,
        lastStatus: 'online',
        vodCount: count,
        updatedAt: nowIso,
      },
    ]);
  }

  await bumpCatalogVersion();
  return entries.length;
}

export async function syncSeriesItemsToCatalog(params: {
  server: ServerRecord;
  items: ParsedSeriesItem[];
  maxImport?: number;
}): Promise<number> {
  const { server, items, maxImport = 10000 } = params;
  if (items.length === 0) return 0;

  const bounded = items.slice(0, maxImport);
  const nowIso = new Date().toISOString();
  const cleanServerName = server.name.trim().slice(0, MAX_LEN.name) || server.id;
  const seriesMap = new Map<string, SeriesItemRecord>();

  for (const item of bounded) {
    const id = makeSeriesId(server.id, item.seriesId).slice(0, MAX_LEN.id);
    if (!seriesMap.has(id)) {
      seriesMap.set(id, {
        id,
        serverId: server.id,
        serverName: cleanServerName,
        seriesId: item.seriesId,
        name: item.name.trim().slice(0, 200),
        category: (item.category || 'مسلسلات').slice(0, MAX_LEN.category),
        coverUrl: (item.coverUrl || '').slice(0, MAX_LEN.url),
        infoUrl: item.infoUrl.slice(0, MAX_LEN.url),
        rating: item.rating,
        updatedAt: nowIso,
      });
    }
  }

  const entries = Array.from(seriesMap.values());
  await Promise.all([
    putMany(STORES.SERIES, entries),
    clearTombstones(entries.map((e) => e.id)),
  ]);

  const srv = await readByKey<ServerRecord>(STORES.SERVERS, server.id);
  if (srv) {
    const count = (await readAll<SeriesItemRecord>(STORES.SERIES)).filter(
      (s) => s.serverId === server.id
    ).length;
    await putMany(STORES.SERVERS, [
      {
        ...srv,
        lastSyncAt: nowIso,
        lastStatus: 'online',
        seriesCount: count,
        updatedAt: nowIso,
      },
    ]);
  }

  await bumpCatalogVersion();
  return entries.length;
}

export async function updateCatalogChannelDetails(params: {
  channelId: string;
  name: string;
  category: string;
  logoUrl: string;
  preferredServerId: string | null;
  isActive: boolean;
}): Promise<void> {
  const existing = await readByKey<ChannelRecord>(STORES.CHANNELS, params.channelId);
  if (!existing) throw new Error('القناة غير موجودة.');

  await putMany(STORES.CHANNELS, [
    {
      ...existing,
      name: params.name.trim().slice(0, MAX_LEN.name),
      category: (params.category.trim() || 'عام').slice(0, MAX_LEN.category),
      logoUrl: params.logoUrl.trim().slice(0, MAX_LEN.url),
      preferredServerId: params.preferredServerId || null,
      isActive: Boolean(params.isActive),
      updatedAt: new Date().toISOString(),
    },
  ]);
  await bumpCatalogVersion();
}

export async function deleteCatalogChannel(
  channelId: string,
  scopedServerId?: string
): Promise<{ deletedChannel: boolean; deletedStreams: number }> {
  const allStreams = await readAll<ChannelStreamRecord>(STORES.STREAMS);
  const matching = scopedServerId
    ? allStreams.filter(
        (s) => s.channelId === channelId && s.serverId === scopedServerId
      )
    : allStreams.filter((s) => s.channelId === channelId);

  const matchingIds = new Set(matching.map((m) => m.id));
  const remainingForChannel = allStreams.filter(
    (s) => s.channelId === channelId && !matchingIds.has(s.id)
  );

  await deleteKeys(STORES.STREAMS, Array.from(matchingIds));

  const tombstones: Array<{ id: string; kind: TombstoneKind; serverId: string }> =
    matching.map((m) => ({
      id: m.id,
      kind: 'stream' as const,
      serverId: m.serverId,
    }));

  const shouldDeleteChannel =
    !scopedServerId || remainingForChannel.length === 0;
  if (shouldDeleteChannel) {
    await deleteKeys(STORES.CHANNELS, [channelId]);
    tombstones.push({
      id: channelId,
      kind: 'channel',
      serverId: scopedServerId || matching[0]?.serverId || 'global',
    });
  }

  await recordTombstones(tombstones);
  await bumpCatalogVersion();

  return {
    deletedChannel: shouldDeleteChannel,
    deletedStreams: matching.length,
  };
}

export async function deleteCatalogStream(streamId: string): Promise<void> {
  const st = await readByKey<ChannelStreamRecord>(STORES.STREAMS, streamId);
  if (!st) return;
  await deleteKeys(STORES.STREAMS, [streamId]);

  const remaining = (await readAll<ChannelStreamRecord>(STORES.STREAMS)).filter(
    (x) => x.channelId === st.channelId
  );
  const tombstones: Array<{ id: string; kind: TombstoneKind; serverId: string }> = [
    { id: streamId, kind: 'stream', serverId: st.serverId },
  ];

  if (remaining.length === 0) {
    await deleteKeys(STORES.CHANNELS, [st.channelId]);
    tombstones.push({
      id: st.channelId,
      kind: 'channel',
      serverId: st.serverId,
    });
  }

  await recordTombstones(tombstones);
  await bumpCatalogVersion();
}

export async function deleteCatalogVodItem(vodId: string): Promise<void> {
  const existing = await readByKey<VodItemRecord>(STORES.VOD, vodId);
  if (!existing) return;
  await deleteKeys(STORES.VOD, [vodId]);
  await recordTombstones([
    { id: vodId, kind: 'vod', serverId: existing.serverId },
  ]);
  await bumpCatalogVersion();
}

export async function deleteCatalogSeriesItem(seriesItemId: string): Promise<void> {
  const existing = await readByKey<SeriesItemRecord>(STORES.SERIES, seriesItemId);
  if (!existing) return;
  await deleteKeys(STORES.SERIES, [seriesItemId]);
  await recordTombstones([
    { id: seriesItemId, kind: 'series', serverId: existing.serverId },
  ]);
  await bumpCatalogVersion();
}

export async function updateCatalogStreamScoreAndHealth(params: {
  streamId: string;
  priorityScore: number;
  isHealthy: boolean;
  clearTempDisable?: boolean;
}): Promise<void> {
  const existing = await readByKey<ChannelStreamRecord>(
    STORES.STREAMS,
    params.streamId
  );
  if (!existing) return;

  await putMany(STORES.STREAMS, [
    {
      ...existing,
      priorityScore: Math.max(0, Math.min(1000, Math.round(params.priorityScore))),
      isHealthy: Boolean(params.isHealthy),
      ...(params.clearTempDisable
        ? { failCount: 0, tempDisabledUntil: null, lastError: null }
        : {}),
      updatedAt: new Date().toISOString(),
    },
  ]);
  await bumpCatalogVersion();
}

export async function resetCatalogStreamHealth(streamId: string): Promise<void> {
  const existing = await readByKey<ChannelStreamRecord>(STORES.STREAMS, streamId);
  if (!existing) return;
  const nowIso = new Date().toISOString();
  await putMany(STORES.STREAMS, [
    {
      ...existing,
      priorityScore: 90,
      isHealthy: true,
      failCount: 0,
      tempDisabledUntil: null,
      lastError: null,
      lastCheckedAt: nowIso,
      updatedAt: nowIso,
    },
  ]);
  await bumpCatalogVersion();
}

export async function recordCatalogFailoverReport(params: {
  stream: ChannelStreamRecord;
  server: ServerRecord;
  reason: string;
}): Promise<void> {
  const { stream, server, reason } = params;
  const eventId = `fe_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const nowIso = new Date().toISOString();

  const impact = computeFailoverImpact({
    currentPriorityScore: stream.priorityScore,
    currentStreamFailCount: stream.failCount ?? 0,
    currentServerFailCount: server.failCount ?? 0,
  });

  const event: FailoverEventRecord = {
    id: eventId,
    channelId: stream.channelId,
    streamId: stream.id,
    serverId: server.id,
    reason: reason.trim().slice(0, MAX_LEN.reason) || 'Stream playback failed',
    reportedAt: nowIso,
  };

  await Promise.all([
    putMany(STORES.FAILOVERS, [event]),
    putMany(STORES.STREAMS, [
      {
        ...stream,
        priorityScore: impact.nextPriorityScore,
        failCount: impact.nextStreamFailCount,
        isHealthy: impact.streamHealthy,
        tempDisabledUntil: impact.streamTempDisabledUntil,
        lastError: reason.trim().slice(0, MAX_LEN.reason),
        lastCheckedAt: nowIso,
        updatedAt: nowIso,
      },
    ]),
    putMany(STORES.SERVERS, [
      {
        ...server,
        failCount: impact.nextServerFailCount,
        ...(impact.serverTempDisabledUntil
          ? { tempDisabledUntil: impact.serverTempDisabledUntil }
          : {}),
        updatedAt: nowIso,
      },
    ]),
  ]);

  await bumpCatalogVersion();
}

export async function deleteCatalogFailoverEvent(eventId: string): Promise<void> {
  await deleteKeys(STORES.FAILOVERS, [eventId]);
  emitCatalogChanged();
}

export async function createCatalogChannelWithMultipleStreams(params: {
  name: string;
  category: string;
  logoUrl: string;
  links: Array<{
    serverId: string;
    serverName?: string;
    streamUrl: string;
    quality: StreamQuality;
  }>;
}): Promise<string> {
  const normalizedKey = normalizeChannelName(params.name);
  const channelId = slugifyChannelKey(normalizedKey).slice(0, MAX_LEN.id);
  const nowIso = new Date().toISOString();

  const existing = await readByKey<ChannelRecord>(STORES.CHANNELS, channelId);
  const ch: ChannelRecord = {
    id: channelId,
    name: params.name.trim().slice(0, MAX_LEN.name),
    normalizedKey: normalizedKey.slice(0, MAX_LEN.name),
    category: (params.category.trim() || 'عام').slice(0, MAX_LEN.category),
    logoUrl: params.logoUrl.trim().slice(0, MAX_LEN.url),
    preferredServerId: existing?.preferredServerId || params.links[0]?.serverId || null,
    isActive: true,
    updatedAt: nowIso,
  };

  const streams: ChannelStreamRecord[] = params.links.map((lnk, idx) => {
    const streamId = `st_${channelId.slice(0, 20)}_${Date.now().toString(36)}_${idx}`.slice(
      0,
      MAX_LEN.id
    );
    const score = Math.min(100, 72 + QUALITY_RANK[lnk.quality] * 7);
    return {
      id: streamId,
      channelId,
      serverId: lnk.serverId,
      serverName: (lnk.serverName || lnk.serverId).slice(0, MAX_LEN.name),
      streamUrl: lnk.streamUrl.trim().slice(0, MAX_LEN.url),
      rawTitle: `${params.name.trim()} ${lnk.quality}`.slice(0, 200),
      quality: lnk.quality,
      priorityScore: score,
      isHealthy: true,
      failCount: 0,
      tempDisabledUntil: null,
      lastError: null,
      lastCheckedAt: nowIso,
      updatedAt: nowIso,
    };
  });

  await Promise.all([
    putMany(STORES.CHANNELS, [ch]),
    putMany(STORES.STREAMS, streams),
    clearTombstones([channelId, ...streams.map((s) => s.id)]),
  ]);

  await bumpCatalogVersion();
  return channelId;
}

export async function seedCatalogQuickSampleChannels(
  servers: ServerRecord[]
): Promise<number> {
  if (servers.length === 0) {
    throw new Error('يرجى إضافة سيرفر واحد على الأقل قبل إدراج القنوات التجريبية.');
  }

  const samples: Array<{
    name: string;
    category: string;
    qualities: StreamQuality[];
  }> = [
    { name: 'beIN Sports 1', category: 'رياضة', qualities: ['4K', 'FHD', 'HD'] },
    { name: 'SSC Sports 1', category: 'رياضة', qualities: ['FHD', 'HD'] },
    { name: 'Al Jazeera', category: 'أخبار', qualities: ['FHD', 'HD'] },
    { name: 'MBC 1', category: 'ترفيه', qualities: ['FHD', 'SD'] },
    { name: 'AD Sports 1', category: 'رياضة', qualities: ['4K', 'HD'] },
    { name: 'National Geographic', category: 'وثائقي', qualities: ['FHD', 'HD'] },
  ];

  const nowIso = new Date().toISOString();
  const chRows: ChannelRecord[] = [];
  const stRows: ChannelStreamRecord[] = [];
  const clearIds: string[] = [];

  samples.forEach((sample, chIdx) => {
    const normalizedKey = normalizeChannelName(sample.name);
    const channelId = slugifyChannelKey(normalizedKey).slice(0, MAX_LEN.id);
    clearIds.push(channelId);
    chRows.push({
      id: channelId,
      name: sample.name,
      normalizedKey,
      category: sample.category,
      logoUrl: '',
      preferredServerId: servers[0].id,
      isActive: true,
      updatedAt: nowIso,
    });

    servers.forEach((srv, srvIdx) => {
      const q = sample.qualities[srvIdx % sample.qualities.length];
      const streamId = `st_sample_${srv.id.slice(0, 16)}_${chIdx}_${srvIdx}`.slice(
        0,
        MAX_LEN.id
      );
      clearIds.push(streamId);
      const endpoints = buildServerApiEndpoints(srv);
      stRows.push({
        id: streamId,
        channelId,
        serverId: srv.id,
        serverName: srv.name.slice(0, MAX_LEN.name),
        streamUrl: `${endpoints.cleanBase}/live/${encodeURIComponent(srv.username)}/${encodeURIComponent(srv.password)}/${100 + chIdx}.ts`.slice(
          0,
          MAX_LEN.url
        ),
        rawTitle: `${sample.name} ${q}`,
        quality: q,
        priorityScore: Math.min(100, 72 + QUALITY_RANK[q] * 7),
        isHealthy: true,
        failCount: 0,
        tempDisabledUntil: null,
        lastError: null,
        lastCheckedAt: nowIso,
        updatedAt: nowIso,
      });
    });
  });

  await Promise.all([
    putMany(STORES.CHANNELS, chRows),
    putMany(STORES.STREAMS, stRows),
    clearTombstones(clearIds),
  ]);
  await bumpCatalogVersion();
  return stRows.length;
}
