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
  where,
  writeBatch,
} from 'firebase/firestore';
import { normalizeChannelName, slugifyChannelKey } from '../domain/channelNormalizer';
import { MAX_LEN, QUALITY_RANK } from '../domain/constants';
import { computeFailoverImpact } from '../domain/playbackResolver';
import type {
  ChannelRecord,
  ChannelStreamRecord,
  FailoverEventRecord,
  ServerRecord,
  StreamQuality,
  VodItemRecord,
} from '../domain/types';
import {
  OperationType,
  db,
  handleFirestoreError,
  toIsoString,
} from './firebase';
import { FIRESTORE_BATCH_LIMIT } from './serverService';

const CHANNELS_COL = 'channels';
const STREAMS_COL = 'channel_streams';
const VOD_COL = 'vod_items';
const FAILOVER_COL = 'failover_events';

function mapChannel(id: string, data: Record<string, unknown>): ChannelRecord {
  return {
    id,
    name: String(data.name || id),
    normalizedKey: String(data.normalizedKey || ''),
    category: String(data.category || 'عام'),
    logoUrl: String(data.logoUrl || ''),
    preferredServerId: data.preferredServerId
      ? String(data.preferredServerId)
      : null,
    isActive: Boolean(data.isActive ?? true),
    streamCount:
      data.streamCount !== undefined ? Number(data.streamCount) : undefined,
    updatedAt: toIsoString(data.updatedAt, new Date().toISOString()),
  };
}

function mapStream(
  id: string,
  data: Record<string, unknown>
): ChannelStreamRecord {
  return {
    id,
    channelId: String(data.channelId || ''),
    serverId: String(data.serverId || ''),
    serverName: data.serverName ? String(data.serverName) : undefined,
    streamUrl: String(data.streamUrl || ''),
    rawTitle: String(data.rawTitle || ''),
    quality: (data.quality as StreamQuality) || 'UNKNOWN',
    priorityScore: Number(data.priorityScore ?? 50),
    isHealthy: Boolean(data.isHealthy ?? true),
    failCount: Number(data.failCount ?? 0),
    tempDisabledUntil: data.tempDisabledUntil
      ? String(data.tempDisabledUntil)
      : null,
    lastError: data.lastError ? String(data.lastError) : null,
    lastCheckedAt: data.lastCheckedAt ? String(data.lastCheckedAt) : null,
    updatedAt: toIsoString(data.updatedAt, new Date().toISOString()),
  };
}

function mapVodItem(id: string, data: Record<string, unknown>): VodItemRecord {
  return {
    id,
    serverId: String(data.serverId || ''),
    serverName: String(data.serverName || data.serverId || ''),
    name: String(data.name || id),
    category: String(data.category || 'أفلام ومكتبة'),
    logoUrl: String(data.logoUrl || ''),
    streamUrl: String(data.streamUrl || ''),
    containerExtension: String(data.containerExtension || 'mp4'),
    updatedAt: toIsoString(data.updatedAt, new Date().toISOString()),
  };
}

function mapFailover(
  id: string,
  data: Record<string, unknown>
): FailoverEventRecord {
  return {
    id,
    channelId: String(data.channelId || ''),
    streamId: String(data.streamId || ''),
    serverId: String(data.serverId || ''),
    reason: String(data.reason || ''),
    reportedAt: toIsoString(data.reportedAt, new Date().toISOString()),
  };
}

export async function listChannels(maxRows = 2500): Promise<ChannelRecord[]> {
  try {
    const q = query(
      collection(db, CHANNELS_COL),
      orderBy('name', 'asc'),
      limit(maxRows)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) =>
      mapChannel(d.id, d.data() as Record<string, unknown>)
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, CHANNELS_COL);
  }
}

export async function listAllStreams(
  maxRows = 5000
): Promise<ChannelStreamRecord[]> {
  try {
    const q = query(collection(db, STREAMS_COL), limit(maxRows));
    const snap = await getDocs(q);
    return snap.docs.map((d) =>
      mapStream(d.id, d.data() as Record<string, unknown>)
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, STREAMS_COL);
  }
}

export async function listVodItems(
  maxRows = 1500,
  serverId?: string
): Promise<VodItemRecord[]> {
  try {
    const q = serverId
      ? query(
          collection(db, VOD_COL),
          where('serverId', '==', serverId),
          limit(maxRows)
        )
      : query(collection(db, VOD_COL), limit(maxRows));
    const snap = await getDocs(q);
    return snap.docs.map((d) =>
      mapVodItem(d.id, d.data() as Record<string, unknown>)
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, VOD_COL);
  }
}

export async function listStreamsForChannel(
  channelId: string
): Promise<ChannelStreamRecord[]> {
  try {
    const q = query(
      collection(db, STREAMS_COL),
      where('channelId', '==', channelId),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) =>
      mapStream(d.id, d.data() as Record<string, unknown>)
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, STREAMS_COL);
  }
}

export async function updateChannelDetails(params: {
  channelId: string;
  name: string;
  category: string;
  logoUrl: string;
  preferredServerId: string | null;
  isActive: boolean;
}): Promise<void> {
  const path = `${CHANNELS_COL}/${params.channelId}`;
  try {
    await updateDoc(doc(db, CHANNELS_COL, params.channelId), {
      name: params.name.trim().slice(0, MAX_LEN.name),
      category: (params.category.trim() || 'عام').slice(0, MAX_LEN.category),
      logoUrl: params.logoUrl.trim().slice(0, MAX_LEN.url),
      preferredServerId: params.preferredServerId || null,
      isActive: Boolean(params.isActive),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateStreamScoreAndHealth(params: {
  streamId: string;
  priorityScore: number;
  isHealthy: boolean;
  clearTempDisable?: boolean;
}): Promise<void> {
  const path = `${STREAMS_COL}/${params.streamId}`;
  try {
    await updateDoc(doc(db, STREAMS_COL, params.streamId), {
      priorityScore: Math.max(0, Math.min(1000, Math.round(params.priorityScore))),
      isHealthy: Boolean(params.isHealthy),
      ...(params.clearTempDisable
        ? { failCount: 0, tempDisabledUntil: null, lastError: null }
        : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function recordFailoverReport(params: {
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

  try {
    const batch = writeBatch(db);

    batch.set(doc(db, FAILOVER_COL, eventId), {
      id: eventId,
      channelId: stream.channelId,
      streamId: stream.id,
      serverId: server.id,
      reason: reason.trim().slice(0, MAX_LEN.reason) || 'Stream playback failed',
      reportedAt: serverTimestamp(),
    });

    batch.update(doc(db, STREAMS_COL, stream.id), {
      priorityScore: impact.nextPriorityScore,
      failCount: impact.nextStreamFailCount,
      isHealthy: impact.streamHealthy,
      tempDisabledUntil: impact.streamTempDisabledUntil,
      lastError: reason.trim().slice(0, MAX_LEN.reason),
      lastCheckedAt: nowIso,
      updatedAt: serverTimestamp(),
    });

    batch.update(doc(db, 'servers', server.id), {
      failCount: impact.nextServerFailCount,
      ...(impact.serverTempDisabledUntil
        ? { tempDisabledUntil: impact.serverTempDisabledUntil }
        : {}),
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, FAILOVER_COL);
  }
}

export async function listFailoverEvents(
  maxRows = 100
): Promise<FailoverEventRecord[]> {
  try {
    const q = query(
      collection(db, FAILOVER_COL),
      orderBy('reportedAt', 'desc'),
      limit(maxRows)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) =>
      mapFailover(d.id, d.data() as Record<string, unknown>)
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, FAILOVER_COL);
  }
}

export async function deleteFailoverEvent(eventId: string): Promise<void> {
  const path = `${FAILOVER_COL}/${eventId}`;
  try {
    await deleteDoc(doc(db, FAILOVER_COL, eventId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function resetStreamHealth(streamId: string): Promise<void> {
  const path = `${STREAMS_COL}/${streamId}`;
  try {
    await updateDoc(doc(db, STREAMS_COL, streamId), {
      priorityScore: 90,
      isHealthy: true,
      failCount: 0,
      tempDisabledUntil: null,
      lastError: null,
      lastCheckedAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function createManualChannelWithStream(params: {
  channelId: string;
  name: string;
  normalizedKey: string;
  category: string;
  logoUrl: string;
  serverId: string;
  serverName?: string;
  streamUrl: string;
  quality: StreamQuality;
}): Promise<void> {
  const channelId = params.channelId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_LEN.id);
  const streamId = `st_manual_${Date.now()}`.slice(0, MAX_LEN.id);
  try {
    await setDoc(
      doc(db, CHANNELS_COL, channelId),
      {
        id: channelId,
        name: params.name.trim().slice(0, MAX_LEN.name),
        normalizedKey: params.normalizedKey.trim().slice(0, MAX_LEN.name),
        category: (params.category.trim() || 'عام').slice(0, MAX_LEN.category),
        logoUrl: params.logoUrl.trim().slice(0, MAX_LEN.url),
        preferredServerId: params.serverId,
        isActive: true,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    await setDoc(doc(db, STREAMS_COL, streamId), {
      id: streamId,
      channelId,
      serverId: params.serverId,
      serverName: (params.serverName || params.serverId).slice(0, MAX_LEN.name),
      streamUrl: params.streamUrl.trim().slice(0, MAX_LEN.url),
      rawTitle: params.name.trim().slice(0, 200),
      quality: params.quality,
      priorityScore: 95,
      isHealthy: true,
      failCount: 0,
      tempDisabledUntil: null,
      lastError: null,
      lastCheckedAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, CHANNELS_COL);
  }
}

export async function createChannelWithMultipleStreams(params: {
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

  try {
    await setDoc(
      doc(db, CHANNELS_COL, channelId),
      {
        id: channelId,
        name: params.name.trim().slice(0, MAX_LEN.name),
        normalizedKey: normalizedKey.slice(0, MAX_LEN.name),
        category: (params.category.trim() || 'عام').slice(0, MAX_LEN.category),
        logoUrl: params.logoUrl.trim().slice(0, MAX_LEN.url),
        preferredServerId: params.links[0]?.serverId || null,
        isActive: true,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    for (let start = 0; start < params.links.length; start += FIRESTORE_BATCH_LIMIT) {
      const chunk = params.links.slice(start, start + FIRESTORE_BATCH_LIMIT);
      const batch = writeBatch(db);
      chunk.forEach((lnk, offset) => {
        const idx = start + offset;
        const streamId = `st_${channelId.slice(0, 24)}_${Date.now().toString(36)}_${idx}`.slice(
          0,
          MAX_LEN.id
        );
        const score = Math.min(100, 72 + QUALITY_RANK[lnk.quality] * 7);
        batch.set(doc(db, STREAMS_COL, streamId), {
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
          updatedAt: serverTimestamp(),
        });
      });
      await batch.commit();
    }
    return channelId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, CHANNELS_COL);
  }
}

export async function deleteServerChannelsAndVod(serverId: string): Promise<{
  deletedStreams: number;
  deletedVod: number;
  deletedChannels: number;
}> {
  try {
    const [streamsSnap, vodSnap] = await Promise.all([
      getDocs(query(collection(db, STREAMS_COL), where('serverId', '==', serverId))),
      getDocs(query(collection(db, VOD_COL), where('serverId', '==', serverId))),
    ]);

    const affectedChannelIds = new Set<string>();
    streamsSnap.docs.forEach((d) => {
      const chId = String((d.data() as { channelId?: string }).channelId || '');
      if (chId) affectedChannelIds.add(chId);
    });

    // Delete streams belonging to this server in 400-op batches
    for (let i = 0; i < streamsSnap.docs.length; i += FIRESTORE_BATCH_LIMIT) {
      const chunk = streamsSnap.docs.slice(i, i + FIRESTORE_BATCH_LIMIT);
      const batch = writeBatch(db);
      chunk.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }

    // Delete VOD items belonging to this server in 400-op batches
    for (let i = 0; i < vodSnap.docs.length; i += FIRESTORE_BATCH_LIMIT) {
      const chunk = vodSnap.docs.slice(i, i + FIRESTORE_BATCH_LIMIT);
      const batch = writeBatch(db);
      chunk.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }

    // Check remaining streams across other servers to avoid leaving orphan channels
    let deletedChannels = 0;
    if (affectedChannelIds.size > 0) {
      const remainingSnap = await getDocs(
        query(collection(db, STREAMS_COL), limit(5000))
      );
      const stillReferenced = new Set<string>();
      remainingSnap.docs.forEach((d) => {
        const chId = String((d.data() as { channelId?: string }).channelId || '');
        if (chId) stillReferenced.add(chId);
      });

      const orphanIds = Array.from(affectedChannelIds).filter(
        (id) => !stillReferenced.has(id)
      );
      for (let i = 0; i < orphanIds.length; i += FIRESTORE_BATCH_LIMIT) {
        const chunk = orphanIds.slice(i, i + FIRESTORE_BATCH_LIMIT);
        const batch = writeBatch(db);
        chunk.forEach((id) => batch.delete(doc(db, CHANNELS_COL, id)));
        await batch.commit();
      }
      deletedChannels = orphanIds.length;
    }

    // Reset channel count on server record (if server doc still exists)
    await updateDoc(doc(db, 'servers', serverId), {
      channelCount: 0,
      lastStatus: 'idle',
      lastError: null,
      updatedAt: serverTimestamp(),
    }).catch(() => undefined);

    return {
      deletedStreams: streamsSnap.docs.length,
      deletedVod: vodSnap.docs.length,
      deletedChannels,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, STREAMS_COL);
  }
}

export async function seedQuickSampleChannels(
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
  try {
    const batch = writeBatch(db);
    let streamCount = 0;

    samples.forEach((sample, chIdx) => {
      const normalizedKey = normalizeChannelName(sample.name);
      const channelId = slugifyChannelKey(normalizedKey).slice(0, MAX_LEN.id);
      batch.set(
        doc(db, CHANNELS_COL, channelId),
        {
          id: channelId,
          name: sample.name,
          normalizedKey,
          category: sample.category,
          logoUrl: '',
          preferredServerId: servers[0].id,
          isActive: true,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      servers.forEach((srv, srvIdx) => {
        const q = sample.qualities[srvIdx % sample.qualities.length];
        const streamId = `st_sample_${srv.id.slice(0, 16)}_${chIdx}_${srvIdx}`.slice(
          0,
          MAX_LEN.id
        );
        const cleanBase = srv.baseUrl.replace(/\/+$/, '');
        batch.set(
          doc(db, STREAMS_COL, streamId),
          {
            id: streamId,
            channelId,
            serverId: srv.id,
            serverName: srv.name.slice(0, MAX_LEN.name),
            streamUrl: `${cleanBase}/live/${encodeURIComponent(srv.username)}/${encodeURIComponent(srv.password)}/${100 + chIdx}.ts`.slice(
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
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
        streamCount++;
      });
    });

    await batch.commit();
    return streamCount;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, CHANNELS_COL);
  }
}
