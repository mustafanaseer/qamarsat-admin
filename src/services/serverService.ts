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
import { INITIAL_SERVERS, MAX_LEN, QUALITY_RANK } from '../domain/constants';
import { parseChannelsAuto, parseXtreamJson } from '../domain/playlistParser';
import {
  normalizeUpstreamUrl,
  type ParsedServerInput,
} from '../domain/serverImportParser';
import type {
  ParsedPlaylistItem,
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

function mapServerDoc(id: string, data: Record<string, unknown>): ServerRecord {
  return {
    id,
    name: String(data.name || id),
    baseUrl: String(data.baseUrl || ''),
    m3uUrl: data.m3uUrl ? String(data.m3uUrl) : undefined,
    username: String(data.username || ''),
    password: String(data.password || ''),
    type: (data.type as ServerType) || 'm3u',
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
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) =>
      mapServerDoc(d.id, d.data() as Record<string, unknown>)
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, SERVERS_COL);
  }
}

export async function seedInitialServers(): Promise<void> {
  try {
    const batch = writeBatch(db);
    for (const tpl of INITIAL_SERVERS) {
      const ref = doc(db, SERVERS_COL, tpl.id);
      batch.set(ref, {
        id: tpl.id,
        name: tpl.name.slice(0, MAX_LEN.name),
        baseUrl: tpl.baseUrl.slice(0, MAX_LEN.url),
        m3uUrl: tpl.m3uUrl ? tpl.m3uUrl.slice(0, MAX_LEN.url) : null,
        username: tpl.username.slice(0, MAX_LEN.username),
        password: tpl.password.slice(0, MAX_LEN.password),
        type: tpl.type,
        priority: tpl.priority,
        isActive: true,
        lastSyncAt: null,
        lastStatus: 'idle',
        lastError: null,
        failCount: 0,
        tempDisabledUntil: null,
        channelCount: 0,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, SERVERS_COL);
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

  const path = `${SERVERS_COL}/${id}`;
  try {
    const payload = {
      name: params.name.trim().slice(0, MAX_LEN.name),
      baseUrl: params.baseUrl.trim().slice(0, MAX_LEN.url),
      m3uUrl: params.m3uUrl?.trim()
        ? params.m3uUrl.trim().slice(0, MAX_LEN.url)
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
    for (let i = 0; i < items.length; i += 350) {
      const chunk = items.slice(i, i + 350);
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
): Promise<{ items: ParsedPlaylistItem[]; totalFound: number; truncated: boolean }> {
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

  const data = (await res.json()) as {
    ok?: boolean;
    error?: string;
    items?: ParsedPlaylistItem[];
    count?: number;
    truncated?: boolean;
  };

  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'تعذر جلب القائمة من السيرفر.');
  }

  return {
    items: data.items || [],
    totalFound: data.count || 0,
    truncated: Boolean(data.truncated),
  };
}

/**
 * Fallback direct fetch from user's browser when upstream IPTV blocks datacenter/cloud IPs (e.g. HTTP 885/403).
 * Works only if the upstream server allows CORS or is HTTP->HTTP/HTTPS permissive.
 */
export async function fetchServerPlaylistFromBrowser(
  server: ServerRecord,
  signal?: AbortSignal
): Promise<ParsedPlaylistItem[]> {
  const cleanBase = normalizeUpstreamUrl(server.baseUrl).replace(/\/+$/, '');
  const urls: Array<{ kind: 'm3u' | 'xtream'; url: string }> = [];

  if (server.type === 'm3u') {
    const m3u = server.m3uUrl
      ? normalizeUpstreamUrl(server.m3uUrl)
      : `${cleanBase}/get.php?username=${encodeURIComponent(server.username)}&password=${encodeURIComponent(server.password)}&type=m3u_plus&output=ts`;
    urls.push({ kind: 'm3u', url: m3u });
    urls.push({
      kind: 'xtream',
      url: `${cleanBase}/player_api.php?username=${encodeURIComponent(server.username)}&password=${encodeURIComponent(server.password)}&action=get_live_streams`,
    });
  } else {
    urls.push({
      kind: 'xtream',
      url: `${cleanBase}/player_api.php?username=${encodeURIComponent(server.username)}&password=${encodeURIComponent(server.password)}&action=get_live_streams`,
    });
    urls.push({
      kind: 'm3u',
      url: `${cleanBase}/get.php?username=${encodeURIComponent(server.username)}&password=${encodeURIComponent(server.password)}&type=m3u_plus&output=ts`,
    });
  }

  let lastError = 'لم يرجع السيرفر أي قنوات من المتصفح.';
  for (const target of urls) {
    try {
      const res = await fetch(target.url, { signal });
      const text = await res.text();
      if (!res.ok) {
        lastError = `استجابة HTTP ${res.status} من السيرفر.`;
        continue;
      }
      if (!text.trim()) {
        lastError = 'السيرفر أعاد استجابة فارغة (0 بايت).';
        continue;
      }

      if (target.kind === 'xtream' || text.trim().startsWith('[') || text.trim().startsWith('{')) {
        try {
          const json = JSON.parse(text);
          if (json && typeof json === 'object' && !Array.isArray(json) && json.user_info) {
            const ui = json.user_info as { auth?: number; status?: string };
            if (ui.auth === 0 || ui.status === 'Disabled' || ui.status === 'Expired') {
              lastError = `بيانات الاشتراك غير مفعلة (${ui.status || 'Disabled'}).`;
              continue;
            }
          }
          if (Array.isArray(json)) {
            const parsed = parseXtreamJson(
              json,
              cleanBase,
              server.username,
              server.password
            );
            if (parsed.length > 0) return parsed;
          }
        } catch {
          // Fall through to auto parser
        }
      }

      const parsed = parseChannelsAuto(text, {
        baseUrl: cleanBase,
        username: server.username,
        password: server.password,
      });
      if (parsed.length > 0) return parsed;
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError =
        'حجب المتصفح الاتصال المباشر (CORS أو Mixed Content). استخدم رفع ملف M3U/TXT بدلاً من ذلك.';
    }
  }

  throw new Error(lastError);
}

function makeStreamId(
  channelId: string,
  serverId: string,
  streamUrl: string
): string {
  let hash = 0x811c9dc5;
  const seed = `${channelId}|${serverId}|${streamUrl}`;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `st_${serverId.slice(0, 20)}_${hex}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export async function syncParsedItemsToFirestore(params: {
  server: ServerRecord;
  items: ParsedPlaylistItem[];
  maxImport?: number;
}): Promise<{ channelsCount: number; streamsCount: number }> {
  const { server, items, maxImport = 120 } = params;
  const bounded = items.slice(0, maxImport);
  const nowIso = new Date().toISOString();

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
    // 1. Write channels first (Firestore rules check exists(channel) on stream create!)
    // Omit preferredServerId so existing admin channel preferences are not overwritten on sync.
    const channelList = Array.from(channelMap.values());
    for (let i = 0; i < channelList.length; i += 350) {
      const chunk = channelList.slice(i, i + 350);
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

    // 2. Write channel_streams
    for (let i = 0; i < streamEntries.length; i += 350) {
      const chunk = streamEntries.slice(i, i + 350);
      const batch = writeBatch(db);
      for (const entry of chunk) {
        const baseScore = 70 + QUALITY_RANK[entry.item.quality] * 7;
        batch.set(
          doc(db, STREAMS_COL, entry.id),
          {
            id: entry.id,
            channelId: entry.channelId,
            serverId: server.id,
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
