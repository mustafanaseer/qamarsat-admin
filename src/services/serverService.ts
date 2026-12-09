import {
  inspectUpstreamResponseText,
  parseChannelsAuto,
  parseM3UPlaylist,
  parseXtreamCategories,
  parseXtreamJson,
  parseXtreamSeriesJson,
  parseXtreamVodJson,
} from '../domain/playlistParser';
import {
  buildServerApiEndpoints,
  type ServerApiEndpoints,
} from '../domain/qamarManifestBuilder';
import {
  serializeVerifiedJson,
  validateQamarSatManifest,
} from '../domain/qamarManifestValidator';
import type { ParsedServerInput } from '../domain/serverImportParser';
import type {
  ParsedPlaylistItem,
  ParsedSeriesItem,
  ParsedVodItem,
  QamarSatManifest,
  QamarSatProtectedCredentialsBundle,
  ServerRecord,
  ServerType,
} from '../domain/types';
import {
  deleteCatalogServerFull,
  listCatalogServers,
  markCatalogPublished,
  markCatalogServerSyncError,
  resetCatalogServerHealth,
  saveCatalogServer,
  saveManyCatalogServers,
  syncParsedLiveItemsToCatalog,
  syncSeriesItemsToCatalog as syncSeriesItemsToCatalogStore,
  syncVodItemsToCatalog,
} from './catalogStore';
import { auth } from './firebase';

export { buildServerApiEndpoints };
export type { ServerApiEndpoints };

export async function listServers(): Promise<ServerRecord[]> {
  return listCatalogServers();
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
  await saveCatalogServer(params);
}

export async function saveManyServers(
  items: ParsedServerInput[]
): Promise<number> {
  return saveManyCatalogServers(items);
}

export async function deleteServer(serverId: string): Promise<{
  deletedStreams: number;
  deletedVod: number;
  deletedSeries: number;
  deletedChannels: number;
}> {
  return deleteCatalogServerFull(serverId);
}

export async function resetServerHealth(serverId: string): Promise<void> {
  await resetCatalogServerHealth(serverId);
}

export async function markServerSyncError(
  serverId: string,
  errorMsg: string
): Promise<void> {
  await markCatalogServerSyncError(serverId, errorMsg);
}

export async function syncParsedItemsToFirestore(params: {
  server: ServerRecord;
  items: ParsedPlaylistItem[];
  maxImport?: number;
}): Promise<{ channelsCount: number; streamsCount: number }> {
  return syncParsedLiveItemsToCatalog(params);
}

export async function syncVodItemsToFirestore(params: {
  server: ServerRecord;
  items: ParsedVodItem[];
  maxImport?: number;
}): Promise<number> {
  return syncVodItemsToCatalog(params);
}

export async function syncSeriesItemsToCatalog(params: {
  server: ServerRecord;
  items: ParsedSeriesItem[];
  maxImport?: number;
}): Promise<number> {
  return syncSeriesItemsToCatalogStore(params);
}

export async function fetchServerPlaylistViaProxy(
  server: ServerRecord,
  signal?: AbortSignal
): Promise<{
  items: ParsedPlaylistItem[];
  vodItems: ParsedVodItem[];
  seriesItems: ParsedSeriesItem[];
  totalFound: number;
  vodFound: number;
  seriesFound: number;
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
        'استجاب الخادم بتنسيق غير متوقع (قد يكون HTML). استخدم نافذة "API / لصق" لفتح رابط API في نافذة جديدة ولصق الاستجابة.'
    );
  }

  const data = JSON.parse(rawText) as {
    ok?: boolean;
    error?: string;
    items?: ParsedPlaylistItem[];
    vodItems?: ParsedVodItem[];
    seriesItems?: ParsedSeriesItem[];
    count?: number;
    vodCount?: number;
    seriesCount?: number;
    truncated?: boolean;
  };

  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'تعذر جلب القائمة من السيرفر.');
  }

  return {
    items: data.items || [],
    vodItems: data.vodItems || [],
    seriesItems: data.seriesItems || [],
    totalFound: data.count || 0,
    vodFound: data.vodCount || 0,
    seriesFound: data.seriesCount || 0,
    truncated: Boolean(data.truncated),
  };
}

/**
 * Direct fetch from user's browser with pre-JSON HTML/empty inspection,
 * Mixed Content (HTTPS -> HTTP) & CORS diagnostic, plus Live + VOD + Series.
 */
export async function fetchServerPlaylistFromBrowser(
  server: ServerRecord,
  signal?: AbortSignal
): Promise<{
  items: ParsedPlaylistItem[];
  vodItems: ParsedVodItem[];
  seriesItems: ParsedSeriesItem[];
}> {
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
  let vodItems: ParsedVodItem[] = [];
  let seriesItems: ParsedSeriesItem[] = [];

  if (server.type === 'xtream') {
    const [catsRes, vodCatsRes, vodRes, seriesCatsRes, seriesRes] =
      await Promise.all([
        fetch(endpoints.liveCategoriesUrl, { signal })
          .then((r) => (r.ok ? r.text() : '[]'))
          .catch(() => '[]'),
        fetch(endpoints.vodCategoriesUrl, { signal })
          .then((r) => (r.ok ? r.text() : '[]'))
          .catch(() => '[]'),
        fetch(endpoints.vodStreamsUrl, { signal })
          .then((r) => (r.ok ? r.text() : '[]'))
          .catch(() => '[]'),
        fetch(endpoints.seriesCategoriesUrl, { signal })
          .then((r) => (r.ok ? r.text() : '[]'))
          .catch(() => '[]'),
        fetch(endpoints.seriesUrl, { signal })
          .then((r) => (r.ok ? r.text() : '[]'))
          .catch(() => '[]'),
      ]);

    liveCategoryMap = parseXtreamCategories(catsRes);
    const vodCategoryMap = parseXtreamCategories(vodCatsRes);
    const seriesCategoryMap = parseXtreamCategories(seriesCatsRes);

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

    const seriesCheck = inspectUpstreamResponseText(seriesRes);
    if (seriesCheck.ok && seriesCheck.kind === 'json') {
      try {
        seriesItems = parseXtreamSeriesJson(
          JSON.parse(seriesRes.replace(/^\uFEFF/, '').trim()),
          endpoints.cleanBase,
          server.username,
          server.password,
          seriesCategoryMap
        );
      } catch {
        seriesItems = [];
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
        if (
          parsed.length > 0 ||
          vodItems.length > 0 ||
          seriesItems.length > 0
        ) {
          return { items: parsed, vodItems, seriesItems };
        }
      } else if (check.kind === 'm3u') {
        const parsed = parseM3UPlaylist(text);
        if (parsed.length > 0) return { items: parsed, vodItems, seriesItems };
      } else {
        const parsed = parseChannelsAuto(text, {
          baseUrl: endpoints.cleanBase,
          username: server.username,
          password: server.password,
          categoryMap: liveCategoryMap,
        });
        if (parsed.length > 0) return { items: parsed, vodItems, seriesItems };
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError =
        'حجب المتصفح الاتصال المباشر بسبب CORS أو Mixed Content. استخدم زر "فتح رابط API في نافذة جديدة" ثم الصق الاستجابة داخل النافذة.';
    }
  }

  throw new Error(lastError);
}

export async function publishQamarSatManifest(params: {
  manifest: QamarSatManifest;
  protectedCredentials: QamarSatProtectedCredentialsBundle;
  sourceServers: ServerRecord[];
}): Promise<{
  version: number;
  updatedAt: string;
  endpointPath: string;
  fullUrl: string;
  byteLength: number;
  credentialsEncrypted: boolean;
}> {
  const validation = validateQamarSatManifest(
    params.manifest,
    params.sourceServers
  );
  if (!validation.valid) {
    throw new Error(
      validation.errors[0] || 'فشل التحقق من الملف قبل النشر.'
    );
  }

  // Ensure both payloads pass JSON.parse round-trip cleanly before transmission
  serializeVerifiedJson(params.manifest, false);
  serializeVerifiedJson(params.protectedCredentials, false);

  const user = auth.currentUser;
  if (!user) throw new Error('يجب تسجيل الدخول أولاً لنشر ملف قمر سات.');
  const token = await user.getIdToken();

  const res = await fetch('/api/qamar-sat/publish', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      publicManifest: params.manifest,
      protectedCredentials: params.protectedCredentials,
    }),
  });

  const data = (await res.json()) as {
    ok?: boolean;
    error?: string;
    version?: number;
    updatedAt?: string;
    byteLength?: number;
    endpointPath?: string;
    credentialsEncrypted?: boolean;
  };

  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'تعذر نشر ملف قمر سات على الخادم.');
  }

  const endpointPath = data.endpointPath || '/api/qamar-sat.json';
  const fullUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${endpointPath}`
      : endpointPath;

  await markCatalogPublished({
    version: params.manifest.version,
    publishedUrl: fullUrl,
  });

  return {
    version: data.version ?? params.manifest.version,
    updatedAt: data.updatedAt ?? params.manifest.updatedAt,
    endpointPath,
    fullUrl,
    byteLength: data.byteLength ?? validation.byteLength,
    credentialsEncrypted: Boolean(data.credentialsEncrypted),
  };
}

export async function fetchEncryptedCredentialsBackup(): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('يجب تسجيل الدخول أولاً.');
  const token = await user.getIdToken();
  const res = await fetch('/api/qamar-sat/encrypted-bundle', {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = 'تعذر تحميل الحزمة المشفرة من الخادم.';
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      // keep default
    }
    throw new Error(msg);
  }
  const verified = serializeVerifiedJson(JSON.parse(text), true);
  return verified.jsonString;
}

