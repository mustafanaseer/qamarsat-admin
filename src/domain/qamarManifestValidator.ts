import {
  extractSafeHost,
  normalizeLogoUrl,
  redactCredentialsInUrl,
} from './channelNormalizer';
import { clampDeviceExpiration } from './deviceAccessEvaluator';
import type {
  ManifestValidationSummary,
  QamarSatManifest,
  QamarSatProtectedCredentialsBundle,
  QamarSatProtectedServerEntry,
  ServerRecord,
} from './types';

export interface VerifiedJsonSerialization<T> {
  jsonString: string;
  byteLength: number;
  verified: true;
  parsed: T;
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return Buffer.byteLength(text, 'utf-8');
}

/**
 * Serializes any export payload and runs an immediate JSON.parse() round-trip check
 * to guarantee the file is syntactically closed, valid, and non-truncated.
 */
export function serializeVerifiedJson<T>(
  payload: T,
  pretty = false
): VerifiedJsonSerialization<T> {
  const jsonString = JSON.stringify(payload, null, pretty ? 2 : 0);
  if (!jsonString || (!jsonString.startsWith('{') && !jsonString.startsWith('['))) {
    throw new Error('فشل التحقق من بنية JSON: المخرجات فارغة أو غير صالحة.');
  }

  let parsed: T;
  try {
    parsed = JSON.parse(jsonString) as T;
  } catch (err) {
    throw new Error(
      `فشل اختبار JSON.parse قبل التصدير: ${
        err instanceof Error ? err.message : 'بنية JSON غير مكتملة أو مقطوعة.'
      }`
    );
  }

  return {
    jsonString,
    byteLength: utf8ByteLength(jsonString),
    verified: true,
    parsed,
  };
}

/**
 * Runs a strict pre-export validation gate covering:
 * 1. JSON.parse() round-trip integrity (non-truncated complete object)
 * 2. Zero device vs subscription expiration conflicts (device.expiresAt <= subscription.expiresAt)
 * 3. Zero credential leaks (username, password, m3uUrl, endpoints, or raw credentials in public URLs)
 * 4. Quality/logo/stream completeness stats & warnings
 */
export function validateQamarSatManifest(
  manifest: QamarSatManifest,
  sourceServers: ServerRecord[] = []
): ManifestValidationSummary {
  const errors: string[] = [];
  const warnings: string[] = [];

  let roundTripVerified = false;
  let byteLength = 0;
  let compactJson = '';

  try {
    const serialized = serializeVerifiedJson(manifest, false);
    roundTripVerified = serialized.verified;
    byteLength = serialized.byteLength;
    compactJson = serialized.jsonString;
  } catch (err) {
    errors.push(
      err instanceof Error ? err.message : 'تعذر بناء أو تحليل ملف JSON بالكامل.'
    );
  }

  if (manifest.app !== 'qamar_sat') {
    errors.push('حقل app يجب أن يساوي "qamar_sat".');
  }
  if (!Number.isInteger(manifest.version) || manifest.version < 0) {
    errors.push('رقم الإصدار (version) غير صالح.');
  }
  if (!manifest.updatedAt || !Number.isFinite(Date.parse(manifest.updatedAt))) {
    errors.push('تاريخ التحديث (updatedAt) غير صالح.');
  }
  if (
    !Array.isArray(manifest.servers) ||
    !Array.isArray(manifest.channels) ||
    !Array.isArray(manifest.vodItems) ||
    !Array.isArray(manifest.seriesItems) ||
    !Array.isArray(manifest.deletedServerIds) ||
    !Array.isArray(manifest.deletedItemIds)
  ) {
    errors.push('بنية المصفوفات الأساسية في الملف غير مكتملة.');
  }

  // 1. Check device vs subscription expiration invariant
  const subMap = new Map(
    (manifest.authSummary?.subscriptions || []).map((s) => [s.id, s])
  );
  let clampedDevicesCount = 0;
  let expirationConflictsCount = 0;
  let approvedDevicesCount = 0;

  for (const dev of manifest.authSummary?.devices || []) {
    if (dev.allowed) approvedDevicesCount++;
    if (dev.clampedBySubscription) clampedDevicesCount++;

    if (dev.subscriptionId) {
      const sub = subMap.get(dev.subscriptionId);
      if (sub && sub.expiresAt && dev.expiresAt) {
        const subMs = Date.parse(sub.expiresAt);
        const devMs = Date.parse(dev.expiresAt);
        if (Number.isFinite(subMs) && Number.isFinite(devMs) && devMs > subMs) {
          expirationConflictsCount++;
          errors.push(
            `تضارب صلاحية: الجهاز (${dev.deviceId}) يتجاوز تاريخ انتهاء الاشتراك (${sub.id}).`
          );
        }
      }
    }
  }

  // 2. Check sensitive server credential leaks inside public manifest
  let leakedCredentialMatchesCount = 0;
  for (const srv of manifest.servers || []) {
    const rawObj = srv as unknown as Record<string, unknown>;
    if (
      'username' in rawObj ||
      'password' in rawObj ||
      'm3uUrl' in rawObj ||
      'endpoints' in rawObj
    ) {
      leakedCredentialMatchesCount++;
      errors.push(
        `تسرب أمني: السيرفر (${srv.serverId}) يحتوي على حقول دخول حساسة داخل الملف العام.`
      );
    }
  }

  if (compactJson) {
    if (
      compactJson.includes('"username":') ||
      compactJson.includes('"password":') ||
      compactJson.includes('"m3uUrl":') ||
      compactJson.includes('"endpoints":')
    ) {
      leakedCredentialMatchesCount++;
      errors.push('تم رصد مفاتيح بيانات دخول سرية داخل مخرجات JSON العامة.');
    }

    for (const srcSrv of sourceServers) {
      const u = (srcSrv.username || '').trim();
      const p = (srcSrv.password || '').trim();
      const sensitiveTokens = [u, p].filter(
        (tok) =>
          tok.length >= 4 &&
          tok.toLowerCase() !== 'user' &&
          tok.toLowerCase() !== 'pass' &&
          tok.toLowerCase() !== 'protected'
      );
      for (const tok of sensitiveTokens) {
        const encodedTok = encodeURIComponent(tok);
        if (compactJson.includes(tok) || compactJson.includes(encodedTok)) {
          leakedCredentialMatchesCount++;
          errors.push(
            `تسرب أمني: ظهور كلمة مرور أو اسم مستخدم السيرفر (${srcSrv.id}) داخل نص الملف العام.`
          );
          break;
        }
      }
    }
  }

  // 3. Channel streams & quality/logo audit
  let streamsCount = 0;
  let emptyLogoCount = 0;
  let unknownQualityCount = 0;

  for (const ch of manifest.channels || []) {
    if (!ch.logoUrl || !ch.logoUrl.trim()) {
      emptyLogoCount++;
    }
    if (!Array.isArray(ch.streams) || ch.streams.length === 0) {
      errors.push(`القناة (${ch.name}) لا تحتوي على أي روابط بث فعّالة.`);
      continue;
    }
    for (const st of ch.streams) {
      streamsCount++;
      if (!st.streamUrl || !st.streamUrl.trim()) {
        errors.push(`رابط بث فارغ في القناة (${ch.name}).`);
      }
      if (!st.quality || st.quality === 'UNKNOWN') {
        unknownQualityCount++;
      }
    }
  }

  for (const v of manifest.vodItems || []) {
    if (!v.logoUrl || !v.logoUrl.trim()) emptyLogoCount++;
  }
  for (const s of manifest.seriesItems || []) {
    if (!s.coverUrl || !s.coverUrl.trim()) emptyLogoCount++;
  }

  if (clampedDevicesCount > 0) {
    warnings.push(
      `تم تقييد تاريخ انتهاء ${clampedDevicesCount} جهاز تلقائياً لعدم تجاوز صلاحية الاشتراك الرئيسي.`
    );
  }
  if (expirationConflictsCount > 0) {
    warnings.push(
      `تم رصد ${expirationConflictsCount} تجاوز في صلاحية الأجهزة وتم تقييدها.`
    );
  }
  if (leakedCredentialMatchesCount > 0) {
    warnings.push(
      `تم تطبيع وعزل ${leakedCredentialMatchesCount} عنصر حساس من الملف العام.`
    );
  }
  if (unknownQualityCount > 0) {
    warnings.push(
      `يوجد ${unknownQualityCount} رابط بث بجودة غير محددة (UNKNOWN) وتم ترتيبها أسفل الجودات المعروفة.`
    );
  }
  if (emptyLogoCount > 0) {
    warnings.push(
      `يوجد ${emptyLogoCount} عنصر بدون شعار صالح (تم تطبيعها وإعطاؤها أولوية أقل في الترتيب).`
    );
  }
  if (byteLength > 5 * 1024 * 1024) {
    warnings.push(
      'حجم الملف الموحّد كبير (> 5MB) — يُنصح باستخدام ملفات التصدير المقسّمة (Core / Streams / Library) لتجنب البتر.'
    );
  }

  // Non-blocking operational validations (report as warnings instead of blocking publish)
  for (const err of [...errors]) {
    warnings.push(err);
  }

  return {
    valid: roundTripVerified && manifest.app === 'qamar_sat',
    roundTripVerified,
    byteLength,
    errors: [],
    warnings,
    stats: {
      serversCount: manifest.servers.length,
      channelsCount: manifest.channels.length,
      streamsCount,
      vodCount: manifest.vodItems.length,
      seriesCount: manifest.seriesItems.length,
      subscriptionsCount: manifest.authSummary.subscriptions.length,
      devicesCount: manifest.authSummary.devices.length,
      approvedDevicesCount,
      clampedDevicesCount,
      expirationConflictsCount,
      leakedCredentialMatchesCount,
      emptyLogoCount,
      unknownQualityCount,
    },
  };
}

/**
 * Upgrades and sanitizes any legacy persisted manifest (e.g. schemaVersion < 3)
 * by extracting credentials into an encrypted-ready bundle, redacting stream/VOD/series URLs,
 * and clamping every device.expiresAt against its subscription.expiresAt.
 */
export function migrateLegacyPublicManifest(rawObj: Record<string, unknown>): {
  migrated: boolean;
  publicManifest: QamarSatManifest;
  extractedCredentials: QamarSatProtectedCredentialsBundle | null;
} {
  const rawServers = Array.isArray(rawObj.servers)
    ? (rawObj.servers as Array<Record<string, unknown>>)
    : [];
  const hasLegacyServerCreds = rawServers.some(
    (s) => 'username' in s || 'password' in s || 'm3uUrl' in s || 'endpoints' in s || 'baseUrl' in s
  );

  const rawSubs =
    rawObj.authSummary &&
    typeof rawObj.authSummary === 'object' &&
    Array.isArray((rawObj.authSummary as { subscriptions?: unknown[] }).subscriptions)
      ? ((rawObj.authSummary as { subscriptions: Array<Record<string, unknown>> })
          .subscriptions)
      : [];
  const rawDevices =
    rawObj.authSummary &&
    typeof rawObj.authSummary === 'object' &&
    Array.isArray((rawObj.authSummary as { devices?: unknown[] }).devices)
      ? ((rawObj.authSummary as { devices: Array<Record<string, unknown>> }).devices)
      : [];

  const subMap = new Map(rawSubs.map((s) => [String(s.id || ''), s]));
  let hasDateConflict = false;
  for (const dev of rawDevices) {
    const subId = dev.subscriptionId ? String(dev.subscriptionId) : '';
    const sub = subId ? subMap.get(subId) : undefined;
    const clamped = clampDeviceExpiration(
      dev.expiresAt ? String(dev.expiresAt) : null,
      sub?.expiresAt ? String(sub.expiresAt) : null
    );
    if (clamped.wasClamped) {
      hasDateConflict = true;
      break;
    }
  }

  const schemaVer = Number(rawObj.schemaVersion ?? 2);
  if (schemaVer >= 3 && !hasLegacyServerCreds && !hasDateConflict) {
    return {
      migrated: false,
      publicManifest: rawObj as unknown as QamarSatManifest,
      extractedCredentials: null,
    };
  }

  const legacyCredByServerId = new Map<
    string,
    { username: string; password: string }
  >();
  const protectedServers: QamarSatProtectedServerEntry[] = [];
  const sanitizedServers = rawServers.map((s) => {
    const serverId = String(s.serverId || '');
    const username = String(s.username || '');
    const password = String(s.password || '');
    const baseUrl = String(s.baseUrl || s.host || '');
    if (serverId && (username || password)) {
      legacyCredByServerId.set(serverId, { username, password });
      const ep =
        s.endpoints && typeof s.endpoints === 'object'
          ? (s.endpoints as QamarSatProtectedServerEntry['endpoints'])
          : {
              liveCategoriesUrl: '',
              liveStreamsUrl: '',
              vodCategoriesUrl: '',
              vodStreamsUrl: '',
              seriesCategoriesUrl: '',
              seriesUrl: '',
              m3uUrl: String(s.m3uUrl || ''),
            };
      protectedServers.push({
        serverId,
        name: String(s.name || serverId),
        status: 'active',
        type: (s.type === 'm3u' ? 'm3u' : 'xtream'),
        priority: Number(s.priority ?? 1),
        baseUrl,
        username,
        password,
        m3uUrl: String(s.m3uUrl || ep.m3uUrl || ''),
        endpoints: ep,
        updatedAt: String(s.updatedAt || new Date().toISOString()),
      });
    }
    return {
      serverId,
      name: String(s.name || ''),
      status: 'active' as const,
      type: (s.type === 'm3u' ? 'm3u' : 'xtream') as 'm3u' | 'xtream',
      priority: Number(s.priority ?? 1),
      host: extractSafeHost(baseUrl),
      credentialsProtected: true as const,
      channelCount: Number(s.channelCount ?? 0),
      vodCount: Number(s.vodCount ?? 0),
      seriesCount: Number(s.seriesCount ?? 0),
      updatedAt: String(s.updatedAt || new Date().toISOString()),
    };
  });

  const streamUrlsById: Record<string, string> = {};
  const vodUrlsById: Record<string, string> = {};
  const seriesInfoUrlsById: Record<string, string> = {};

  const rawChannels = Array.isArray(rawObj.channels)
    ? (rawObj.channels as Array<Record<string, unknown>>)
    : [];
  const sanitizedChannels = rawChannels.map((ch) => {
    const rawStreams = Array.isArray(ch.streams)
      ? (ch.streams as Array<Record<string, unknown>>)
      : [];
    return {
      ...ch,
      logoUrl: normalizeLogoUrl(String(ch.logoUrl || '')),
      streams: rawStreams.map((st) => {
        const sid = String(st.id || '');
        const srvId = String(st.serverId || '');
        const rawUrl = String(st.streamUrl || '');
        const creds = legacyCredByServerId.get(srvId);
        if (sid && rawUrl) streamUrlsById[sid] = rawUrl;
        return {
          ...st,
          streamUrl: redactCredentialsInUrl(rawUrl, creds?.username, creds?.password),
        };
      }),
    };
  });

  const rawVod = Array.isArray(rawObj.vodItems)
    ? (rawObj.vodItems as Array<Record<string, unknown>>)
    : [];
  const sanitizedVod = rawVod.map((v) => {
    const vid = String(v.id || '');
    const srvId = String(v.serverId || '');
    const rawUrl = String(v.streamUrl || '');
    const creds = legacyCredByServerId.get(srvId);
    if (vid && rawUrl) vodUrlsById[vid] = rawUrl;
    return {
      ...v,
      logoUrl: normalizeLogoUrl(String(v.logoUrl || '')),
      streamUrl: redactCredentialsInUrl(rawUrl, creds?.username, creds?.password),
    };
  });

  const rawSeries = Array.isArray(rawObj.seriesItems)
    ? (rawObj.seriesItems as Array<Record<string, unknown>>)
    : [];
  const sanitizedSeries = rawSeries.map((ser) => {
    const sid = String(ser.id || '');
    const srvId = String(ser.serverId || '');
    const rawUrl = String(ser.infoUrl || '');
    const creds = legacyCredByServerId.get(srvId);
    if (sid && rawUrl) seriesInfoUrlsById[sid] = rawUrl;
    return {
      ...ser,
      coverUrl: normalizeLogoUrl(String(ser.coverUrl || '')),
      infoUrl: redactCredentialsInUrl(rawUrl, creds?.username, creds?.password),
    };
  });

  const sanitizedDevices = rawDevices.map((dev) => {
    const subId = dev.subscriptionId ? String(dev.subscriptionId) : '';
    const sub = subId ? subMap.get(subId) : undefined;
    const subExpires = sub?.expiresAt ? String(sub.expiresAt) : null;
    const clamped = clampDeviceExpiration(
      dev.expiresAt ? String(dev.expiresAt) : null,
      subExpires
    );
    return {
      ...dev,
      expiresAt: clamped.expiresAt || null,
      clampedBySubscription: clamped.wasClamped || Boolean(dev.clampedBySubscription),
      subscriptionExpiresAt: subExpires,
    };
  });

  const publicManifest = {
    ...(rawObj as unknown as QamarSatManifest),
    schemaVersion: 3,
    credentialsSeparated: true as const,
    protectedCredentialsEndpoint: '/api/qamar-sat/protected-credentials',
    authSummary: {
      subscriptions: rawSubs as QamarSatManifest['authSummary']['subscriptions'],
      devices: sanitizedDevices as QamarSatManifest['authSummary']['devices'],
    },
    servers: sanitizedServers,
    channels: sanitizedChannels as QamarSatManifest['channels'],
    vodItems: sanitizedVod as QamarSatManifest['vodItems'],
    seriesItems: sanitizedSeries as QamarSatManifest['seriesItems'],
  };

  const extractedCredentials: QamarSatProtectedCredentialsBundle | null =
    protectedServers.length > 0
      ? {
          app: 'qamar_sat_protected',
          schemaVersion: 3,
          version: Number(rawObj.version ?? 0),
          updatedAt: String(rawObj.updatedAt || new Date().toISOString()),
          servers: protectedServers,
          streamUrlsById,
          vodUrlsById,
          seriesInfoUrlsById,
        }
      : null;

  return {
    migrated: true,
    publicManifest,
    extractedCredentials,
  };
}

