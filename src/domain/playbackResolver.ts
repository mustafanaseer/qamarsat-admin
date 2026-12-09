import { detectQuality } from './channelNormalizer';
import {
  FAILOVER_SCORE_PENALTY,
  FAILOVER_TEMP_DISABLE_SECONDS,
  FAILOVER_THRESHOLD_FOR_TEMP_DISABLE,
  QUALITY_RANK,
} from './constants';
import type {
  ChannelRecord,
  ChannelStreamRecord,
  PlaybackCandidate,
  PlaybackManifest,
  ServerRecord,
  StreamQuality,
} from './types';

function isTempDisabled(
  tempDisabledUntil: string | null | undefined,
  nowMs: number
): boolean {
  if (!tempDisabledUntil) return false;
  const untilMs = Date.parse(tempDisabledUntil);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

function resolveEffectiveQuality(stream: ChannelStreamRecord): StreamQuality {
  if (stream.quality && stream.quality !== 'UNKNOWN') {
    return stream.quality;
  }
  return detectQuality(stream.rawTitle, stream.streamUrl);
}

export function resolvePlaybackCandidates(params: {
  channel: ChannelRecord;
  streams: ChannelStreamRecord[];
  servers: ServerRecord[];
  nowMs?: number;
}): PlaybackManifest {
  const { channel, streams, servers, nowMs = Date.now() } = params;

  if (!channel.isActive) {
    return {
      allowed: false,
      channelId: channel.id,
      channelName: channel.name,
      preferredServerId: channel.preferredServerId,
      generatedAt: new Date(nowMs).toISOString(),
      totalCandidates: 0,
      excludedDisabledCount: 0,
      candidates: [],
    };
  }

  const serverMap = new Map<string, ServerRecord>();
  for (const srv of servers) {
    serverMap.set(srv.id, srv);
  }

  const channelStreams = streams.filter((s) => s.channelId === channel.id);

  let excludedDisabledCount = 0;
  const eligible: Array<{
    stream: ChannelStreamRecord;
    server: ServerRecord;
    effectiveQuality: StreamQuality;
  }> = [];

  for (const stream of channelStreams) {
    const server = serverMap.get(stream.serverId);
    if (!server || !server.isActive) {
      excludedDisabledCount++;
      continue;
    }
    if (isTempDisabled(server.tempDisabledUntil, nowMs)) {
      excludedDisabledCount++;
      continue;
    }
    if (!stream.isHealthy || isTempDisabled(stream.tempDisabledUntil, nowMs)) {
      excludedDisabledCount++;
      continue;
    }
    eligible.push({
      stream,
      server,
      effectiveQuality: resolveEffectiveQuality(stream),
    });
  }

  // Determine Tier 1 primary server: preferredServerId if active/available, otherwise lowest priority number (1 = highest)
  const availableServerIds = new Set(eligible.map((e) => e.server.id));
  let primaryServerId: string | null = null;

  if (channel.preferredServerId && availableServerIds.has(channel.preferredServerId)) {
    primaryServerId = channel.preferredServerId;
  } else if (eligible.length > 0) {
    const sortedServers = [...eligible]
      .map((e) => e.server)
      .sort((a, b) => a.priority - b.priority);
    primaryServerId = sortedServers[0]?.id ?? null;
  }

  const sortWithinServer = (
    a: { stream: ChannelStreamRecord; effectiveQuality: StreamQuality },
    b: { stream: ChannelStreamRecord; effectiveQuality: StreamQuality }
  ) => {
    const qDiff = QUALITY_RANK[b.effectiveQuality] - QUALITY_RANK[a.effectiveQuality];
    if (qDiff !== 0) return qDiff;
    const pScoreDiff = b.stream.priorityScore - a.stream.priorityScore;
    if (pScoreDiff !== 0) return pScoreDiff;
    return a.stream.id.localeCompare(b.stream.id);
  };

  const tier1And2 = eligible
    .filter((e) => e.server.id === primaryServerId)
    .sort(sortWithinServer);

  const tier3 = eligible
    .filter((e) => e.server.id !== primaryServerId)
    .sort((a, b) => {
      const pDiff = a.server.priority - b.server.priority;
      if (pDiff !== 0) return pDiff;
      return sortWithinServer(a, b);
    });

  const candidates: PlaybackCandidate[] = [];

  tier1And2.forEach(({ stream, server, effectiveQuality }, idx) => {
    const tier: 1 | 2 = idx === 0 ? 1 : 2;
    candidates.push({
      streamId: stream.id,
      serverId: server.id,
      serverName: server.name,
      serverPriority: server.priority,
      streamUrl: stream.streamUrl,
      rawTitle: stream.rawTitle,
      quality: effectiveQuality,
      priorityScore: stream.priorityScore,
      tier,
      tierLabel:
        tier === 1
          ? 'المصدر الرئيسي المفضل'
          : 'رابط بديل داخل نفس السيرفر',
    });
  });

  tier3.forEach(({ stream, server, effectiveQuality }) => {
    candidates.push({
      streamId: stream.id,
      serverId: server.id,
      serverName: server.name,
      serverPriority: server.priority,
      streamUrl: stream.streamUrl,
      rawTitle: stream.rawTitle,
      quality: effectiveQuality,
      priorityScore: stream.priorityScore,
      tier: 3,
      tierLabel: 'سيرفر احتياطي بديل',
    });
  });

  return {
    allowed: candidates.length > 0,
    channelId: channel.id,
    channelName: channel.name,
    preferredServerId: channel.preferredServerId,
    generatedAt: new Date(nowMs).toISOString(),
    totalCandidates: candidates.length,
    excludedDisabledCount,
    candidates,
  };
}

export function computeFailoverImpact(params: {
  currentPriorityScore: number;
  currentStreamFailCount: number;
  currentServerFailCount: number;
  nowMs?: number;
  tempDisableSeconds?: number;
}): {
  nextPriorityScore: number;
  nextStreamFailCount: number;
  nextServerFailCount: number;
  streamTempDisabledUntil: string | null;
  serverTempDisabledUntil: string | null;
  streamHealthy: boolean;
} {
  const {
    currentPriorityScore,
    currentStreamFailCount,
    currentServerFailCount,
    nowMs = Date.now(),
    tempDisableSeconds = FAILOVER_TEMP_DISABLE_SECONDS,
  } = params;

  const nextPriorityScore = Math.max(0, currentPriorityScore - FAILOVER_SCORE_PENALTY);
  const nextStreamFailCount = currentStreamFailCount + 1;
  const nextServerFailCount = currentServerFailCount + 1;
  const untilIso = new Date(nowMs + tempDisableSeconds * 1000).toISOString();

  const shouldTempDisableStream = nextStreamFailCount >= FAILOVER_THRESHOLD_FOR_TEMP_DISABLE;
  const shouldTempDisableServer =
    nextServerFailCount >= FAILOVER_THRESHOLD_FOR_TEMP_DISABLE * 2;

  return {
    nextPriorityScore,
    nextStreamFailCount,
    nextServerFailCount,
    streamTempDisabledUntil: shouldTempDisableStream ? untilIso : null,
    serverTempDisabledUntil: shouldTempDisableServer ? untilIso : null,
    streamHealthy: !shouldTempDisableStream,
  };
}
