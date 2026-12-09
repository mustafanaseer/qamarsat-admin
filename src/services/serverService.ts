import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { slugifyChannelKey } from '../domain/channelNormalizer';
import { MAX_LEN, QUALITY_RANK } from '../domain/constants';
import {
  inspectUpstreamResponseText,
  parseChannelsAuto,
  parseM3UPlaylist,
  parseXtreamCategories,
  parseXtreamJson,
  parseXtreamVodJson,
} from '../domain/playlistParser';
import {
  normalizeUpstreamUrl,
  type ParsedServerInput,
} from '../domain/serverImportParser';
import type {
  ParsedPlaylistItem,
  ParsedVodItem,
  ServerRecord,
  ServerSyncStatus,
  ServerType,
} from '../domain/types';
import {
  OperationType,
  auth,
  db,
  handleFirestoreError,
  toIsoString,
} from './firebase';

const SERVERS_COL = 'servers';
const CHANNELS_COL = 'channels';
const STREAMS_COL = 'channel_streams';
const VOD_COL = 'vod_items';
export const FIRESTORE_BATCH_LIMIT = 400;

export interface ServerApiEndpoints {
  cleanBase: string;
  liveCategoriesUrl: string;
  liveStreamsUrl: string;
  vodCategoriesUrl: string;
  vodStreamsUrl: string;
  m3uUrl: string;
}

export function buildServerApiEndpoints(
  server: Pick<ServerRecord, 'baseUrl' | 'm3uUrl' | 'username' | 'password'>
): ServerApiEndpoints {
  const cleanBase = normalizeUpstreamUrl(server.baseUrl).replace(/\/+$/, '');
  const u = encodeURIComponent(server.username || '');
  const p = encodeURIComponent(server.password || '');
  return {
    cleanBase,
    liveCategoriesUrl: `${cleanBase}/player_api.php?username=${u}&password=${p}&action=get_live_categories`,
    liveStreamsUrl: `${cleanBase}/player_api.php?username=${u}&password=${p}&action=get_live_streams`,
    vodCategoriesUrl: `${cleanBase}/player_api.php?username=${u}&password=${p}&action=get_vod_categories`,
    vodStreamsUrl: `${cleanBase}/player_api.php?username=${u}&password=${p}&action=get_vod_streams`,
    m3uUrl: server.m3uUrl
      ? normalizeUpstreamUrl(server.m3uUrl)
      : `${cleanBase}/get.php?username=${u}&password=${p}&type=m3u_plus&output=ts`,
  };
}

function mapServerDoc(id: string, data: Record<string, unknown>): ServerRecord {
  return {
    id,
    name: String(data.name || id),
    baseUrl: String(data.baseUrl || ''),
    m3uUrl: data.m3uUrl ? String(data.m3uUrl) : undefined,
    username: String(data.username || ''),
    password: String(data.password || ''),
    type: (data.type as ServerType) || 'xtream',
    priority: Number(data.priority ?? 1),
    isActive: Boolean(data.isActive ?? true),
    lastSyncAt: data.lastSyncAt ? String(data.lastSyncAt) : null,
    lastStatus: (data.lastStatus as ServerSyncStatus) || 'idle',
    lastError: data.lastError ? String(data.lastError) : null,
    failCount: Number(data.failCount ?? 0),
    tempDisabledUntil: data.tempDisabledUntil
      ? String(data.tempDisabledUntil)
      : null,
    channelCount: Number(data.channelCount ?? 0),
    updatedAt: toIsoString(data.updatedAt, new Date().toISOString()),
  };
}

export async function listServers(): Promise<ServerRecord[]> {
  try {
    const q = query(
      collection(db, SERVERS_COL),
      orderBy('priority', 'asc'),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) =>
      mapServerDoc(d.id, d.data() as Record<string, unknown>)
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, SERVERS_COL);
  }
}

export async function saveServer(params: {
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
}): Promise<void> {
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

  const path = `${SERVERS_COL}/${id}`;
  try {
    const payload = {
      name: finalName,
      baseUrl: cleanBase.slice(0, MAX_LEN.url),
      m3uUrl: params.m3uUrl?.trim()
        ? normalizeUpstreamUrl(params.m3uUrl).slice(0, MAX_LEN.url)
        : null,
      username: params.username.trim().slice(0, MAX_LEN.username),
      password: params.password.trim().slice(0, MAX_LEN.password),
      type: params.type,
      priority: Math.max(1, Math.min(1000, Math.round(params.priority))),
      isActive: Boolean(params.isActive),
      updatedAt: serverTimestamp(),
    };

    if (params.isNew) {
      await setDoc(doc(db, SERVERS_COL, id), {
        id,
        ...payload,
        lastSyncAt: null,
        lastStatus: 'idle',
        lastError: null,
        failCount: 0,
        tempDisabledUntil: null,
        channelCount: 0,
      });
    } else {
      await updateDoc(doc(db, SERVERS_COL, id), payload);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function saveManyServers(
  items: ParsedServerInput[]
): Promise<number> {
  if (items.length === 0) return 0;
  try {
    for (let i = 0; i < items.length; i += FIRESTORE_BATCH_LIMIT) {
      const chunk = items.slice(i, i + FIRESTORE_BATCH_LIMIT);
      const batch = writeBatch(db);
      for (const item of chunk) {
        const id = item.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_LEN.id);
        if (!id) continue;
        batch.set(
          doc(db, SERVERS_COL, id),
          {
            id,
            name: item.name.trim().slice(0, MAX_LEN.name),
            baseUrl: normalizeUpstreamUrl(item.baseUrl).slice(0, MAX_LEN.url),
            m3uUrl: item.m3uUrl
              ? normalizeUpstreamUrl(item.m3uUrl).slice(0, MAX_LEN.url)
              : null,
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
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
      await batch.commit();
    }
    return items.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, SERVERS_COL);
  }
}

export async function deleteServer(serverId: string): Promise<void> {
  const path = `${SERVERS_COL}/${serverId}`;
  try {
    await deleteDoc(doc(db, SERVERS_COL, serverId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function resetServerHealth(serverId: string): Promise<void> {
  const path = `${SERVERS_COL}/${serverId}`;
  try {
    await updateDoc(doc(db, SERVERS_COL, serverId), {
      failCount: 0,
      tempDisabledUntil: null,
      lastStatus: 'online',
      lastError: null,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function fetchServerPlaylistViaProxy(
  server: ServerRecord,
  signal?: AbortSignal
): Promise<{
  items: ParsedPlaylistItem[];
  vodItems: ParsedVodItem[];
  totalFound: number;
  vodFound: number;
  truncated: boolean;
}> {
  const user = auth.currentUser;
  if (!user) throw new Error('يجب تسجيل الدخول أولاً.');
  const token = await user.getIdToken();

  const res = await fetch('/api/sync-proxy', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      type: server.type,
      baseUrl: server.baseUrl,
      m3uUrl: server.m3uUrl || '',
      username: server.username,
      password: server.password,
    }),
  });

  const rawText = await res.text();
  const check = inspectUpstreamResponseText(rawText);
  if (!check.ok || check.kind !== 'json') {
    throw new Error(
      check.message ||
        'استجاب الخادم بتنسيق غير متوقع (قد يكون HTML). استخدم نافذة "ملف / لصق" لفتح رابط API في نافذة جديدة ولصق الاستجابة.'
    );
  }

  const data = JSON.parse(rawText) as {
    ok?: boolean;
    error?: string;
    items?: ParsedPlaylistItem[];
    vodItems?: ParsedVodItem[];
    count?: number;
    vodCount?: number;
    truncated?: boolean;
  };

  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'تعذر جلب القائمة من السيرفر.');
  }

  return {
    items: data.items || [],
    vodItems: data.vodItems || [],
    totalFound: data.count || 0,
    vodFound: data.vodCount || 0,
    truncated: Boolean(data.truncated),
  };
}

/**
 * Direct fetch from user's browser with pre-JSON HTML/empty inspection,
 * Mixed Content (HTTPS -> HTTP) & CORS diagnostic, and VOD support.
 */
export async function fetchServerPlaylistFromBrowser(
  server: ServerRecord,
  signal?: AbortSignal
): Promise<{ items: ParsedPlaylistItem[]; vodItems: ParsedVodItem[] }> {
  const endpoints = buildServerApiEndpoints(server);
  const isHttpsPage =
    typeof window !== 'undefined' && window.location.protocol === 'https:';
  const isHttpUpstream = endpoints.cleanBase.startsWith('http://');

  if (isHttpsPage && isHttpUpstream) {
    throw new Error(
      'حظر المتصفح الاتصال المباشر بسبب Mixed Content (الصفحة تعمل بـ HTTPS بينما السيرفر HTTP). افتح رابط API في نافذة جديدة وانسخ الاستجابة داخل مربع اللصق.'
    );
  }

  let liveCategoryMap: Record<string, string> = {};
  let vodCategoryMap: Record<string, string> = {};
  let vodItems: ParsedVodItem[] = [];

  if (server.type === 'xtream') {
    const [catsRes, vodCatsRes, vodRes] = await Promise.all([
      fetch(endpoints.liveCategoriesUrl, { signal })
        .then((r) => (r.ok ? r.text() : '[]'))
        .catch(() => '[]'),
      fetch(endpoints.vodCategoriesUrl, { signal })
        .then((r) => (r.ok ? r.text() : '[]'))
        .catch(() => '[]'),
      fetch(endpoints.vodStreamsUrl, { signal })
        .then((r) => (r.ok ? r.text() : '[]'))
        .catch(() => '[]'),
    ]);

    liveCategoryMap = parseXtreamCategories(catsRes);
    vodCategoryMap = parseXtreamCategories(vodCatsRes);

    const vodCheck = inspectUpstreamResponseText(vodRes);
    if (vodCheck.ok && vodCheck.kind === 'json') {
      try {
        vodItems = parseXtreamVodJson(
          JSON.parse(vodRes.replace(/^\uFEFF/, '').trim()),
          endpoints.cleanBase,
          server.username,
          server.password,
          vodCategoryMap
        );
      } catch {
        vodItems = [];
      }
    }
  }

  const urls: Array<{ kind: 'm3u' | 'xtream'; url: string }> =
    server.type === 'm3u'
      ? [
          { kind: 'm3u', url: endpoints.m3uUrl },
          { kind: 'xtream', url: endpoints.liveStreamsUrl },
        ]
      : [
          { kind: 'xtream', url: endpoints.liveStreamsUrl },
          { kind: 'm3u', url: endpoints.m3uUrl },
        ];

  let lastError = 'لم يرجع السيرفر أي قنوات من المتصفح.';
  for (const target of urls) {
    try {
      const res = await fetch(target.url, { signal });
      const text = await res.text();
      if (!res.ok) {
        lastError = `استجابة HTTP ${res.status} من السيرفر.`;
        continue;
      }

      const check = inspectUpstreamResponseText(text);
      if (!check.ok) {
        lastError = check.message || lastError;
        continue;
      }

      if (check.kind === 'json') {
        const json = JSON.parse(text.replace(/^\uFEFF/, '').trim()) as unknown;
        if (
          json &&
          typeof json === 'object' &&
          !Array.isArray(json) &&
          (json as { user_info?: { auth?: number; status?: string } }).user_info
        ) {
          const ui = (json as { user_info: { auth?: number; status?: string } })
            .user_info;
          if (ui.auth === 0 || ui.status === 'Disabled' || ui.status === 'Expired') {
            lastError = `بيانات الاشتراك غير مفعلة (${ui.status || 'Disabled'}).`;
            continue;
          }
        }
        const parsed = parseXtreamJson(
          json,
          endpoints.cleanBase,
          server.username,
          server.password,
          liveCategoryMap
        );
        if (parsed.length > 0 || vodItems.length > 0) {
          return { items: parsed, vodItems };
        }
      } else if (check.kind === 'm3u') {
        const parsed = parseM3UPlaylist(text);
        if (parsed.length > 0) return { items: parsed, vodItems };
      } else {
        const parsed = parseChannelsAuto(text, {
          baseUrl: endpoints.cleanBase,
          username: server.username,
          password: server.password,
          categoryMap: liveCategoryMap,
        });
        if (parsed.length > 0) return { items: parsed, vodItems };
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError =
        'حجب المتصفح الاتصال المباشر بسبب CORS أو Mixed Content. استخدم زر "فتح رابط API في نافذة جديدة" ثم الصق الاستجابة داخل النافذة.';
    }
  }

  throw new Error(lastError);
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

export async function syncParsedItemsToFirestore(params: {
  server: ServerRecord;
  items: ParsedPlaylistItem[];
  maxImport?: number;
}): Promise<{ channelsCount: number; streamsCount: number }> {
  const { server, items, maxImport = 10000 } = params;
  const bounded = items.slice(0, maxImport);
  const nowIso = new Date().toISOString();
  const cleanServerName = server.name.trim().slice(0, MAX_LEN.name) || server.id;

  // Deduplicate channels & streams within batch
  const channelMap = new Map<
    string,
    {
      id: string;
      name: string;
      normalizedKey: string;
      category: string;
      logoUrl: string;
    }
  >();

  const streamMap = new Map<
    string,
    {
      id: string;
      channelId: string;
      item: ParsedPlaylistItem;
    }
  >();

  for (const item of bounded) {
    const channelId = slugifyChannelKey(item.normalizedKey).slice(0, MAX_LEN.id);
    if (!channelMap.has(channelId)) {
      channelMap.set(channelId, {
        id: channelId,
        name: item.cleanName.slice(0, MAX_LEN.name),
        normalizedKey: item.normalizedKey.slice(0, MAX_LEN.name),
        category: (item.category || 'عام').slice(0, MAX_LEN.category),
        logoUrl: (item.logoUrl || '').slice(0, MAX_LEN.url),
      });
    }
    const streamId = makeStreamId(channelId, server.id, item.streamUrl).slice(
      0,
      MAX_LEN.id
    );
    if (!streamMap.has(streamId)) {
      streamMap.set(streamId, { id: streamId, channelId, item });
    }
  }
  const streamEntries = Array.from(streamMap.values());

  try {
    // 1. Write channels in <= 400 batch chunks (Firestore rules check exists(channel) on stream create)
    const channelList = Array.from(channelMap.values());
    for (let i = 0; i < channelList.length; i += FIRESTORE_BATCH_LIMIT) {
      const chunk = channelList.slice(i, i + FIRESTORE_BATCH_LIMIT);
      const batch = writeBatch(db);
      for (const ch of chunk) {
        batch.set(
          doc(db, CHANNELS_COL, ch.id),
          {
            id: ch.id,
            name: ch.name,
            normalizedKey: ch.normalizedKey,
            category: ch.category,
            logoUrl: ch.logoUrl,
            isActive: true,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
      await batch.commit();
    }

    // 2. Write channel_streams in <= 400 batch chunks with serverId + serverName
    for (let i = 0; i < streamEntries.length; i += FIRESTORE_BATCH_LIMIT) {
      const chunk = streamEntries.slice(i, i + FIRESTORE_BATCH_LIMIT);
      const batch = writeBatch(db);
      for (const entry of chunk) {
        const baseScore = 70 + QUALITY_RANK[entry.item.quality] * 7;
        batch.set(
          doc(db, STREAMS_COL, entry.id),
          {
            id: entry.id,
            channelId: entry.channelId,
            serverId: server.id,
            serverName: cleanServerName,
            streamUrl: entry.item.streamUrl.slice(0, MAX_LEN.url),
            rawTitle: entry.item.rawTitle.slice(0, 200),
            quality: entry.item.quality,
            priorityScore: Math.min(100, baseScore),
            isHealthy: true,
            failCount: 0,
            tempDisabledUntil: null,
            lastError: null,
            lastCheckedAt: nowIso,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
      await batch.commit();
    }

    // 3. Update server sync status
    await updateDoc(doc(db, SERVERS_COL, server.id), {
      lastSyncAt: nowIso,
      lastStatus: 'online',
      lastError: null,
      channelCount: streamEntries.length,
      updatedAt: serverTimestamp(),
    });

    return {
      channelsCount: channelList.length,
      streamsCount: streamEntries.length,
    };
  } catch (err) {
    await updateDoc(doc(db, SERVERS_COL, server.id), {
      lastStatus: 'error',
      lastError:
        err instanceof Error ? err.message.slice(0, 480) : 'فشل المزامنة',
      updatedAt: serverTimestamp(),
    }).catch(() => undefined);
    handleFirestoreError(err, OperationType.WRITE, SERVERS_COL);
  }
}

export async function syncVodItemsToFirestore(params: {
  server: ServerRecord;
  items: ParsedVodItem[];
  maxImport?: number;
}): Promise<number> {
  const { server, items, maxImport = 5000 } = params;
  if (items.length === 0) return 0;

  const bounded = items.slice(0, maxImport);
  const cleanServerName = server.name.trim().slice(0, MAX_LEN.name) || server.id;
  const vodMap = new Map<string, { id: string; item: ParsedVodItem }>();

  for (const item of bounded) {
    const id = makeVodId(server.id, item.streamUrl).slice(0, MAX_LEN.id);
    if (!vodMap.has(id)) {
      vodMap.set(id, { id, item });
    }
  }

  const entries = Array.from(vodMap.values());
  try {
    for (let i = 0; i < entries.length; i += FIRESTORE_BATCH_LIMIT) {
      const chunk = entries.slice(i, i + FIRESTORE_BATCH_LIMIT);
      const batch = writeBatch(db);
      for (const entry of chunk) {
        batch.set(
          doc(db, VOD_COL, entry.id),
          {
            id: entry.id,
            serverId: server.id,
            serverName: cleanServerName,
            name: entry.item.name.trim().slice(0, 200),
            category: (entry.item.category || 'أفلام ومكتبة').slice(
              0,
              MAX_LEN.category
            ),
            logoUrl: (entry.item.logoUrl || '').slice(0, MAX_LEN.url),
            streamUrl: entry.item.streamUrl.slice(0, MAX_LEN.url),
            containerExtension: (entry.item.containerExtension || 'mp4').slice(
              0,
              20
            ),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
      await batch.commit();
    }
    return entries.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, VOD_COL);
  }
}

export async function markServerSyncError(
  serverId: string,
  errorMsg: string
): Promise<void> {
  const path = `${SERVERS_COL}/${serverId}`;
  try {
    await updateDoc(doc(db, SERVERS_COL, serverId), {
      lastStatus: 'error',
      lastError: errorMsg.slice(0, MAX_LEN.reason),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}
