import type {
  ChannelRecord,
  ChannelStreamRecord,
  FailoverEventRecord,
  SeriesItemRecord,
  ServerRecord,
  StreamQuality,
  VodItemRecord,
} from '../domain/types';
import {
  createCatalogChannelWithMultipleStreams,
  deleteCatalogChannel,
  deleteCatalogFailoverEvent,
  deleteCatalogSeriesItem,
  deleteCatalogServerContentOnly,
  deleteCatalogStream,
  deleteCatalogVodItem,
  listCatalogChannels,
  listCatalogFailovers,
  listCatalogSeries,
  listCatalogStreams,
  listCatalogVod,
  recordCatalogFailoverReport,
  resetCatalogStreamHealth,
  seedCatalogQuickSampleChannels,
  updateCatalogChannelDetails,
  updateCatalogStreamScoreAndHealth,
} from './catalogStore';

export async function listChannels(maxRows = 15000): Promise<ChannelRecord[]> {
  return listCatalogChannels(maxRows);
}

export async function listAllStreams(
  maxRows = 30000
): Promise<ChannelStreamRecord[]> {
  return listCatalogStreams(maxRows);
}

export async function listVodItems(
  maxRows = 20000,
  serverId?: string
): Promise<VodItemRecord[]> {
  return listCatalogVod(maxRows, serverId);
}

export async function listSeriesItems(
  maxRows = 20000,
  serverId?: string
): Promise<SeriesItemRecord[]> {
  return listCatalogSeries(maxRows, serverId);
}

export async function listStreamsForChannel(
  channelId: string
): Promise<ChannelStreamRecord[]> {
  const all = await listCatalogStreams(30000);
  return all.filter((s) => s.channelId === channelId);
}

export async function updateChannelDetails(params: {
  channelId: string;
  name: string;
  category: string;
  logoUrl: string;
  preferredServerId: string | null;
  isActive: boolean;
}): Promise<void> {
  return updateCatalogChannelDetails(params);
}

export async function deleteChannel(
  channelId: string,
  scopedServerId?: string
): Promise<{ deletedChannel: boolean; deletedStreams: number }> {
  return deleteCatalogChannel(channelId, scopedServerId);
}

export async function deleteStream(streamId: string): Promise<void> {
  return deleteCatalogStream(streamId);
}

export async function deleteVodItem(vodId: string): Promise<void> {
  return deleteCatalogVodItem(vodId);
}

export async function deleteSeriesItem(seriesItemId: string): Promise<void> {
  return deleteCatalogSeriesItem(seriesItemId);
}

export async function updateStreamScoreAndHealth(params: {
  streamId: string;
  priorityScore: number;
  isHealthy: boolean;
  clearTempDisable?: boolean;
}): Promise<void> {
  return updateCatalogStreamScoreAndHealth(params);
}

export async function recordFailoverReport(params: {
  stream: ChannelStreamRecord;
  server: ServerRecord;
  reason: string;
}): Promise<void> {
  return recordCatalogFailoverReport(params);
}

export async function listFailoverEvents(
  maxRows = 150
): Promise<FailoverEventRecord[]> {
  return listCatalogFailovers(maxRows);
}

export async function deleteFailoverEvent(eventId: string): Promise<void> {
  return deleteCatalogFailoverEvent(eventId);
}

export async function resetStreamHealth(streamId: string): Promise<void> {
  return resetCatalogStreamHealth(streamId);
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
  await createCatalogChannelWithMultipleStreams({
    name: params.name,
    category: params.category,
    logoUrl: params.logoUrl,
    links: [
      {
        serverId: params.serverId,
        serverName: params.serverName,
        streamUrl: params.streamUrl,
        quality: params.quality,
      },
    ],
  });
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
  return createCatalogChannelWithMultipleStreams(params);
}

export async function deleteServerChannelsAndVod(serverId: string): Promise<{
  deletedStreams: number;
  deletedVod: number;
  deletedSeries: number;
  deletedChannels: number;
}> {
  return deleteCatalogServerContentOnly(serverId);
}

export async function seedQuickSampleChannels(
  servers: ServerRecord[]
): Promise<number> {
  return seedCatalogQuickSampleChannels(servers);
}
