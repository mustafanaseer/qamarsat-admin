import {
  extractSafeHost,
  normalizeLogoUrl,
  redactCredentialsInUrl,
} from './channelNormalizer';
import { QUALITY_RANK } from './constants';
import { evaluateDeviceAccess } from './deviceAccessEvaluator';
import { resolvePlaybackCandidates } from './playbackResolver';
import { normalizeUpstreamUrl } from './serverImportParser';
import type {
  ChannelRecord,
  ChannelStreamRecord,
  DeviceRecord,
  QamarSatManifest,
  QamarSatManifestChannel,
  QamarSatProtectedCredentialsBundle,
  QamarSatProtectedServerEntry,
  QamarSatServerEntry,
  SeriesItemRecord,
  ServerRecord,
  SplitQamarSatExports,
  SubscriptionRecord,
  TombstoneRecord,
  VodItemRecord,
} from './types';

export interface ServerApiEndpoints {
  cleanBase: string;
  liveCategoriesUrl: string;
  liveStreamsUrl: string;
  vodCategoriesUrl: string;
  vodStreamsUrl: string;
  seriesCategoriesUrl: string;
  seriesUrl: string;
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
    seriesCategoriesUrl: `${cleanBase}/player_api.php?username=${u}&password=${p}&action=get_series_categories`,
    seriesUrl: `${cleanBase}/player_api.php?username=${u}&password=${p}&action=get_series`,
    m3uUrl: server.m3uUrl
      ? normalizeUpstreamUrl(server.m3uUrl)
      : `${cleanBase}/get.php?username=${u}&password=${p}&type=m3u_plus&output=ts`,
  };
}

function getActiveServers(servers: ServerRecord[], nowMs: number): ServerRecord[] {
  return servers
    .filter((srv) => {
      if (!srv.isActive) return false;
      if (srv.tempDisabledUntil && Date.parse(srv.tempDisabledUntil) > nowMs) {
        return false;
      }
      return true;
    })
    .sort((a, b) => a.priority - b.priority);
}

/**
 * Builds the PUBLIC Qamar Sat manifest (safe to expose to the client app).
 * Sensitive credentials (username, password, m3uUrl, API endpoints, and URL login tokens)
 * are completely stripped/redacted and placed in buildProtectedCredentialsBundle().
 */
export function buildQamarSatManifest(params: {
  version: number;
  updatedAt?: string;
  servers: ServerRecord[];
  channels: ChannelRecord[];
  streams: ChannelStreamRecord[];
  vodItems: VodItemRecord[];
  seriesItems: SeriesItemRecord[];
  tombstones: TombstoneRecord[];
  devices: DeviceRecord[];
  subscriptions: SubscriptionRecord[];
  nowMs?: number;
}): QamarSatManifest {
  const nowMs = params.nowMs ?? Date.now();
  const updatedAt = params.updatedAt || new Date(nowMs).toISOString();

  const activeServers = getActiveServers(params.servers, nowMs);
  const activeServerIds = new Set(activeServers.map((s) => s.id));
  const serverById = new Map(params.servers.map((s) => [s.id, s]));

  // Index VOD and Series per server (active servers only)
  const activeVod = params.vodItems.filter((v) => activeServerIds.has(v.serverId));
  const activeSeries = params.seriesItems.filter((s) =>
    activeServerIds.has(s.serverId)
  );

  // Group streams per channel, keeping only streams on active servers
  const streamsByChannel = new Map<string, ChannelStreamRecord[]>();
  let activeStreamsCount = 0;
  for (const st of params.streams) {
    if (!activeServerIds.has(st.serverId)) continue;
    const arr = streamsByChannel.get(st.channelId) || [];
    arr.push(st);
    streamsByChannel.set(st.channelId, arr);
    activeStreamsCount++;
  }

  const serverChannelCounters = new Map<string, number>();
  const serverVodCounters = new Map<string, number>();
  const serverSeriesCounters = new Map<string, number>();

  for (const stList of streamsByChannel.values()) {
    const seenSrv = new Set<string>();
    for (const st of stList) {
      if (!seenSrv.has(st.serverId)) {
        seenSrv.add(st.serverId);
        serverChannelCounters.set(
          st.serverId,
          (serverChannelCounters.get(st.serverId) || 0) + 1
        );
      }
    }
  }
  for (const vod of activeVod) {
    serverVodCounters.set(
      vod.serverId,
      (serverVodCounters.get(vod.serverId) || 0) + 1
    );
  }
  for (const ser of activeSeries) {
    serverSeriesCounters.set(
      ser.serverId,
      (serverSeriesCounters.get(ser.serverId) || 0) + 1
    );
  }

  // Public server entries contain ONLY host + counts + metadata (zero credentials or secret endpoints)
  const manifestServers: QamarSatServerEntry[] = activeServers.map((srv) => ({
    serverId: srv.id,
    name: srv.name,
    status: 'active',
    type: srv.type,
    priority: srv.priority,
    host: extractSafeHost(srv.baseUrl),
    credentialsProtected: true,
    channelCount: serverChannelCounters.get(srv.id) || 0,
    vodCount: serverVodCounters.get(srv.id) || 0,
    seriesCount: serverSeriesCounters.get(srv.id) || 0,
    updatedAt: srv.updatedAt,
  }));

  // Active channels with ordered playback candidates, normalized logos, quality ranking, and credential redaction
  const manifestChannels: QamarSatManifestChannel[] = params.channels
    .filter((ch) => ch.isActive)
    .map((ch) => {
      const chStreams = streamsByChannel.get(ch.id) || [];
      const resolved = resolvePlaybackCandidates({
        channel: ch,
        streams: chStreams,
        servers: activeServers,
        nowMs,
      });

      const streamMetaMap = new Map(chStreams.map((s) => [s.id, s]));
      return {
        id: ch.id,
        name: ch.name,
        normalizedKey: ch.normalizedKey,
        category: (ch.category || 'عام').trim(),
        logoUrl: normalizeLogoUrl(ch.logoUrl),
        preferredServerId: ch.preferredServerId,
        status: 'active' as const,
        updatedAt: ch.updatedAt,
        streams: resolved.candidates.map((cand) => {
          const srv = serverById.get(cand.serverId);
          return {
            id: cand.streamId,
            serverId: cand.serverId,
            serverName: cand.serverName,
            streamUrl: redactCredentialsInUrl(
              cand.streamUrl,
              srv?.username,
              srv?.password
            ),
            rawTitle: cand.rawTitle,
            quality: cand.quality,
            priorityScore: cand.priorityScore,
            isHealthy: streamMetaMap.get(cand.streamId)?.isHealthy ?? true,
          };
        }),
      };
    })
    .filter((ch) => ch.streams.length > 0)
    .sort((a, b) => {
      const catCmp = a.category.localeCompare(b.category, 'ar');
      if (catCmp !== 0) return catCmp;
      // Channels with valid logo appear before empty-logo entries in the same category
      const logoDiff = (b.logoUrl ? 1 : 0) - (a.logoUrl ? 1 : 0);
      if (logoDiff !== 0) return logoDiff;
      // Higher best stream quality ranks above lower/UNKNOWN quality
      const bestA = Math.max(...a.streams.map((s) => QUALITY_RANK[s.quality] ?? 0), 0);
      const bestB = Math.max(...b.streams.map((s) => QUALITY_RANK[s.quality] ?? 0), 0);
      if (bestB !== bestA) return bestB - bestA;
      return a.name.localeCompare(b.name, 'ar');
    });

  // Normalized & redacted VOD and Series lists sorted deterministically
  const manifestVod = activeVod
    .map((v) => {
      const srv = serverById.get(v.serverId);
      return {
        ...v,
        category: (v.category || 'أفلام ومكتبة').trim(),
        logoUrl: normalizeLogoUrl(v.logoUrl),
        streamUrl: redactCredentialsInUrl(v.streamUrl, srv?.username, srv?.password),
        status: 'active' as const,
      };
    })
    .sort((a, b) => {
      const catCmp = a.category.localeCompare(b.category, 'ar');
      if (catCmp !== 0) return catCmp;
      const logoDiff = (b.logoUrl ? 1 : 0) - (a.logoUrl ? 1 : 0);
      if (logoDiff !== 0) return logoDiff;
      return a.name.localeCompare(b.name, 'ar');
    });

  const manifestSeries = activeSeries
    .map((s) => {
      const srv = serverById.get(s.serverId);
      return {
        ...s,
        category: (s.category || 'مسلسلات').trim(),
        coverUrl: normalizeLogoUrl(s.coverUrl),
        infoUrl: redactCredentialsInUrl(s.infoUrl, srv?.username, srv?.password),
        status: 'active' as const,
      };
    })
    .sort((a, b) => {
      const catCmp = a.category.localeCompare(b.category, 'ar');
      if (catCmp !== 0) return catCmp;
      const coverDiff = (b.coverUrl ? 1 : 0) - (a.coverUrl ? 1 : 0);
      if (coverDiff !== 0) return coverDiff;
      return a.name.localeCompare(b.name, 'ar');
    });

  // Subscriptions & Devices evaluation (evaluateDeviceAccess automatically clamps device.expiresAt <= sub.expiresAt)
  const subMap = new Map(params.subscriptions.map((s) => [s.id, s]));
  const activeCountBySub = new Map<string, number>();
  for (const dev of params.devices) {
    if (dev.subscriptionId && dev.status === 'active') {
      activeCountBySub.set(
        dev.subscriptionId,
        (activeCountBySub.get(dev.subscriptionId) || 0) + 1
      );
    }
  }

  const evaluatedDevices = params.devices.map((dev) => {
    const sub = dev.subscriptionId ? subMap.get(dev.subscriptionId) || null : null;
    const evaluation = evaluateDeviceAccess({
      device: dev,
      subscription: sub,
      activeDevicesInSubscriptionCount: dev.subscriptionId
        ? activeCountBySub.get(dev.subscriptionId) || 0
        : 0,
      nowMs,
    });
    return {
      ...evaluation,
      deviceName: dev.deviceName,
      platform: dev.platform,
      model: dev.model,
      rawStatus: dev.status,
    };
  });

  // Explicit deletions: exclude any ID that is currently active again
  const activeChannelIds = new Set(manifestChannels.map((c) => c.id));
  const activeAllStreamIds = new Set(params.streams.map((s) => s.id));
  const activeVodIds = new Set(activeVod.map((v) => v.id));
  const activeSeriesIds = new Set(activeSeries.map((s) => s.id));

  const validTombstones = params.tombstones.filter((t) => {
    if (t.kind === 'server') return !params.servers.some((s) => s.id === t.id);
    if (t.kind === 'channel') return !activeChannelIds.has(t.id);
    if (t.kind === 'stream') return !activeAllStreamIds.has(t.id);
    if (t.kind === 'vod') return !activeVodIds.has(t.id);
    if (t.kind === 'series') return !activeSeriesIds.has(t.id);
    return true;
  });

  const deletedServerIds = Array.from(
    new Set(
      validTombstones
        .filter((t) => t.kind === 'server')
        .map((t) => t.id)
    )
  );

  const deletedItemIds = Array.from(
    new Set(
      validTombstones
        .filter((t) => t.kind !== 'server')
        .map((t) => t.id)
    )
  );

  const approvedSubscriptionsCount = params.subscriptions.filter(
    (s) => s.status === 'active' && (!s.expiresAt || Date.parse(s.expiresAt) > nowMs)
  ).length;
  const approvedDevicesCount = evaluatedDevices.filter((d) => d.allowed).length;

  return {
    app: 'qamar_sat',
    schemaVersion: 3,
    version: params.version,
    updatedAt,
    credentialsSeparated: true,
    protectedCredentialsEndpoint: '/api/qamar-sat/protected-credentials',
    summary: {
      activeServersCount: manifestServers.length,
      activeChannelsCount: manifestChannels.length,
      activeStreamsCount,
      vodCount: manifestVod.length,
      seriesCount: manifestSeries.length,
      deletedServersCount: deletedServerIds.length,
      deletedItemsCount: deletedItemIds.length,
      approvedSubscriptionsCount,
      approvedDevicesCount,
    },
    authSummary: {
      subscriptions: params.subscriptions.map((s) => ({
        id: s.id,
        label: s.label,
        planType: s.planType,
        status: s.status,
        maxDevices: s.maxDevices,
        startsAt: s.startsAt,
        expiresAt: s.expiresAt,
        updatedAt: s.updatedAt,
      })),
      devices: evaluatedDevices,
    },
    servers: manifestServers,
    channels: manifestChannels,
    vodItems: manifestVod,
    seriesItems: manifestSeries,
    deletedServerIds,
    deletedItemIds,
    tombstones: validTombstones,
  };
}

/**
 * Builds the PROTECTED credentials & upstream URL bundle stored encrypted on the server
 * and served only via authenticated route /api/qamar-sat/protected-credentials.
 */
export function buildProtectedCredentialsBundle(params: {
  version: number;
  updatedAt?: string;
  servers: ServerRecord[];
  streams: ChannelStreamRecord[];
  vodItems: VodItemRecord[];
  seriesItems: SeriesItemRecord[];
  nowMs?: number;
}): QamarSatProtectedCredentialsBundle {
  const nowMs = params.nowMs ?? Date.now();
  const updatedAt = params.updatedAt || new Date(nowMs).toISOString();
  const activeServers = getActiveServers(params.servers, nowMs);
  const activeServerIds = new Set(activeServers.map((s) => s.id));

  const protectedServers: QamarSatProtectedServerEntry[] = activeServers.map((srv) => {
    const endpoints = buildServerApiEndpoints(srv);
    return {
      serverId: srv.id,
      name: srv.name,
      status: 'active',
      type: srv.type,
      priority: srv.priority,
      baseUrl: endpoints.cleanBase,
      username: srv.username,
      password: srv.password,
      m3uUrl: endpoints.m3uUrl,
      endpoints: {
        liveCategoriesUrl: endpoints.liveCategoriesUrl,
        liveStreamsUrl: endpoints.liveStreamsUrl,
        vodCategoriesUrl: endpoints.vodCategoriesUrl,
        vodStreamsUrl: endpoints.vodStreamsUrl,
        seriesCategoriesUrl: endpoints.seriesCategoriesUrl,
        seriesUrl: endpoints.seriesUrl,
        m3uUrl: endpoints.m3uUrl,
      },
      updatedAt: srv.updatedAt,
    };
  });

  const streamUrlsById: Record<string, string> = {};
  for (const st of params.streams) {
    if (activeServerIds.has(st.serverId) && st.streamUrl) {
      streamUrlsById[st.id] = st.streamUrl;
    }
  }

  const vodUrlsById: Record<string, string> = {};
  for (const v of params.vodItems) {
    if (activeServerIds.has(v.serverId) && v.streamUrl) {
      vodUrlsById[v.id] = v.streamUrl;
    }
  }

  const seriesInfoUrlsById: Record<string, string> = {};
  for (const s of params.seriesItems) {
    if (activeServerIds.has(s.serverId) && s.infoUrl) {
      seriesInfoUrlsById[s.id] = s.infoUrl;
    }
  }

  return {
    app: 'qamar_sat_protected',
    schemaVersion: 3,
    version: params.version,
    updatedAt,
    servers: protectedServers,
    streamUrlsById,
    vodUrlsById,
    seriesInfoUrlsById,
  };
}

/**
 * Splits a complete QamarSatManifest into 3 lighter verified JSON files
 * (core metadata/auth, channels & streams, VOD/Series library) to avoid large-payload truncation.
 */
export function buildSplitQamarSatExports(
  manifest: QamarSatManifest
): SplitQamarSatExports {
  const streamsCount = manifest.channels.reduce(
    (sum, ch) => sum + ch.streams.length,
    0
  );
  return {
    core: {
      app: 'qamar_sat',
      part: 'core',
      schemaVersion: manifest.schemaVersion,
      version: manifest.version,
      updatedAt: manifest.updatedAt,
      credentialsSeparated: true,
      protectedCredentialsEndpoint: manifest.protectedCredentialsEndpoint,
      summary: manifest.summary,
      authSummary: manifest.authSummary,
      servers: manifest.servers,
      deletedServerIds: manifest.deletedServerIds,
      deletedItemIds: manifest.deletedItemIds,
      tombstones: manifest.tombstones,
    },
    channelsAndStreams: {
      app: 'qamar_sat',
      part: 'streams',
      schemaVersion: manifest.schemaVersion,
      version: manifest.version,
      updatedAt: manifest.updatedAt,
      channelsCount: manifest.channels.length,
      streamsCount,
      channels: manifest.channels,
    },
    library: {
      app: 'qamar_sat',
      part: 'library',
      schemaVersion: manifest.schemaVersion,
      version: manifest.version,
      updatedAt: manifest.updatedAt,
      vodCount: manifest.vodItems.length,
      seriesCount: manifest.seriesItems.length,
      vodItems: manifest.vodItems,
      seriesItems: manifest.seriesItems,
    },
  };
}
