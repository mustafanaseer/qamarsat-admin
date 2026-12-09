export type AdminRole = 'super_admin' | 'admin' | 'editor';

export interface AdminPermissions {
  servers: boolean;
  channels: boolean;
  devices: boolean;
  subscriptions: boolean;
  logs: boolean;
  admins: boolean;
}

export interface AdminRecord {
  id: string; // normalized lowercase email
  email: string;
  role: AdminRole;
  permissions: AdminPermissions;
  isActive: boolean;
  addedBy: string;
  createdAt: string;
  updatedAt: string;
}

export type ServerType = 'm3u' | 'xtream';
export type ServerSyncStatus = 'online' | 'error' | 'syncing' | 'idle';

export interface ServerRecord {
  id: string;
  name: string;
  baseUrl: string;
  m3uUrl?: string;
  username: string;
  password: string;
  type: ServerType;
  priority: number; // 1 = highest priority
  isActive: boolean;
  lastSyncAt: string | null;
  lastStatus: ServerSyncStatus;
  lastError?: string | null;
  failCount: number;
  tempDisabledUntil: string | null;
  channelCount?: number;
  vodCount?: number;
  seriesCount?: number;
  updatedAt: string;
}

export type StreamQuality = '4K' | 'FHD' | 'HD' | 'SD' | 'UNKNOWN';

export interface ChannelRecord {
  id: string;
  name: string;
  normalizedKey: string;
  category: string;
  logoUrl: string;
  preferredServerId: string | null;
  isActive: boolean;
  streamCount?: number;
  updatedAt: string;
}

export interface ChannelStreamRecord {
  id: string;
  channelId: string;
  serverId: string;
  serverName?: string;
  streamUrl: string;
  rawTitle: string;
  quality: StreamQuality;
  priorityScore: number;
  isHealthy: boolean;
  failCount?: number;
  tempDisabledUntil?: string | null;
  lastError: string | null;
  lastCheckedAt: string | null;
  updatedAt: string;
}

export interface VodItemRecord {
  id: string;
  serverId: string;
  serverName: string;
  name: string;
  category: string;
  logoUrl: string;
  streamUrl: string;
  containerExtension: string;
  updatedAt: string;
}

export interface ParsedVodItem {
  name: string;
  category: string;
  logoUrl: string;
  streamUrl: string;
  containerExtension: string;
}

export interface SeriesItemRecord {
  id: string;
  serverId: string;
  serverName: string;
  seriesId: string;
  name: string;
  category: string;
  coverUrl: string;
  infoUrl: string;
  rating?: string;
  updatedAt: string;
}

export interface ParsedSeriesItem {
  seriesId: string;
  name: string;
  category: string;
  coverUrl: string;
  infoUrl: string;
  rating?: string;
}

export type TombstoneKind = 'server' | 'channel' | 'stream' | 'vod' | 'series';

export interface TombstoneRecord {
  id: string;
  kind: TombstoneKind;
  serverId: string;
  status: 'deleted';
  deletedAt: string;
}

export interface UpstreamInspectionResult {
  ok: boolean;
  kind: 'json' | 'm3u' | 'html' | 'empty' | 'text';
  message?: string;
}

export interface FailoverEventRecord {
  id: string;
  channelId: string;
  streamId: string;
  serverId: string;
  reason: string;
  reportedAt: string;
}

export type SubscriptionStatus = 'active' | 'expired' | 'suspended';

export interface SubscriptionRecord {
  id: string;
  label: string;
  planType: string;
  maxDevices: number;
  startsAt: string;
  expiresAt: string;
  status: SubscriptionStatus;
  notes: string;
  updatedAt: string;
}

export type DeviceStatus = 'active' | 'suspended' | 'expired' | 'pending';

export interface DeviceRecord {
  deviceId: string;
  deviceName: string;
  platform: string;
  model: string;
  subscriptionId: string | null;
  status: DeviceStatus;
  expiresAt: string;
  blockReason: string;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ParsedPlaylistItem {
  rawTitle: string;
  normalizedKey: string;
  cleanName: string;
  category: string;
  logoUrl: string;
  streamUrl: string;
  quality: StreamQuality;
}

export interface PlaybackCandidate {
  streamId: string;
  serverId: string;
  serverName: string;
  serverPriority: number;
  streamUrl: string;
  rawTitle: string;
  quality: StreamQuality;
  priorityScore: number;
  tier: 1 | 2 | 3;
  tierLabel: string;
}

export interface PlaybackManifest {
  allowed: boolean;
  channelId: string;
  channelName: string;
  preferredServerId: string | null;
  generatedAt: string;
  totalCandidates: number;
  excludedDisabledCount: number;
  candidates: PlaybackCandidate[];
}

export type DeviceAccessReasonCode =
  | 'ALLOWED'
  | 'DEVICE_NOT_FOUND'
  | 'DEVICE_SUSPENDED'
  | 'DEVICE_EXPIRED'
  | 'DEVICE_PENDING'
  | 'SUBSCRIPTION_NOT_FOUND'
  | 'SUBSCRIPTION_EXPIRED'
  | 'SUBSCRIPTION_SUSPENDED'
  | 'MAX_DEVICES_EXCEEDED';

export interface DeviceAccessEvaluation {
  allowed: boolean;
  reasonCode: DeviceAccessReasonCode;
  userMessage: string;
  deviceId: string;
  deviceStatus: DeviceStatus | 'missing';
  expiresAt: string | null;
  clampedBySubscription?: boolean;
  subscriptionExpiresAt?: string | null;
  blockReason: string;
  paywallRequired: boolean;
  subscriptionId: string | null;
  subscriptionStatus: SubscriptionStatus | null;
  maxDevices: number | null;
}

export interface QamarSatServerEntry {
  serverId: string;
  name: string;
  status: 'active';
  type: ServerType;
  priority: number;
  host: string;
  credentialsProtected: true;
  channelCount: number;
  vodCount: number;
  seriesCount: number;
  updatedAt: string;
}

export interface QamarSatProtectedServerEntry {
  serverId: string;
  name: string;
  status: 'active';
  type: ServerType;
  priority: number;
  baseUrl: string;
  username: string;
  password: string;
  m3uUrl: string;
  endpoints: {
    liveCategoriesUrl: string;
    liveStreamsUrl: string;
    vodCategoriesUrl: string;
    vodStreamsUrl: string;
    seriesCategoriesUrl: string;
    seriesUrl: string;
    m3uUrl: string;
  };
  updatedAt: string;
}

export interface QamarSatProtectedCredentialsBundle {
  app: 'qamar_sat_protected';
  schemaVersion: number;
  version: number;
  updatedAt: string;
  servers: QamarSatProtectedServerEntry[];
  streamUrlsById: Record<string, string>;
  vodUrlsById: Record<string, string>;
  seriesInfoUrlsById: Record<string, string>;
}

export interface QamarSatManifestChannelStream {
  id: string;
  serverId: string;
  serverName: string;
  streamUrl: string;
  rawTitle: string;
  quality: StreamQuality;
  priorityScore: number;
  isHealthy: boolean;
}

export interface QamarSatManifestChannel {
  id: string;
  name: string;
  normalizedKey: string;
  category: string;
  logoUrl: string;
  preferredServerId: string | null;
  status: 'active';
  updatedAt: string;
  streams: QamarSatManifestChannelStream[];
}

export interface QamarSatManifest {
  app: 'qamar_sat';
  schemaVersion: number;
  version: number;
  updatedAt: string;
  credentialsSeparated: true;
  protectedCredentialsEndpoint: string;
  summary: {
    activeServersCount: number;
    activeChannelsCount: number;
    activeStreamsCount: number;
    vodCount: number;
    seriesCount: number;
    deletedServersCount: number;
    deletedItemsCount: number;
    approvedSubscriptionsCount: number;
    approvedDevicesCount: number;
  };
  authSummary: {
    subscriptions: Array<{
      id: string;
      label: string;
      planType: string;
      status: SubscriptionStatus;
      maxDevices: number;
      startsAt: string;
      expiresAt: string;
      updatedAt: string;
    }>;
    devices: Array<
      DeviceAccessEvaluation & {
        deviceName: string;
        platform: string;
        model: string;
        rawStatus: DeviceStatus;
      }
    >;
  };
  servers: QamarSatServerEntry[];
  channels: QamarSatManifestChannel[];
  vodItems: Array<VodItemRecord & { status: 'active' }>;
  seriesItems: Array<SeriesItemRecord & { status: 'active' }>;
  deletedServerIds: string[];
  deletedItemIds: string[];
  tombstones: TombstoneRecord[];
}

export interface SplitQamarSatExports {
  core: {
    app: 'qamar_sat';
    part: 'core';
    schemaVersion: number;
    version: number;
    updatedAt: string;
    credentialsSeparated: true;
    protectedCredentialsEndpoint: string;
    summary: QamarSatManifest['summary'];
    authSummary: QamarSatManifest['authSummary'];
    servers: QamarSatServerEntry[];
    deletedServerIds: string[];
    deletedItemIds: string[];
    tombstones: TombstoneRecord[];
  };
  channelsAndStreams: {
    app: 'qamar_sat';
    part: 'streams';
    schemaVersion: number;
    version: number;
    updatedAt: string;
    channelsCount: number;
    streamsCount: number;
    channels: QamarSatManifestChannel[];
  };
  library: {
    app: 'qamar_sat';
    part: 'library';
    schemaVersion: number;
    version: number;
    updatedAt: string;
    vodCount: number;
    seriesCount: number;
    vodItems: QamarSatManifest['vodItems'];
    seriesItems: QamarSatManifest['seriesItems'];
  };
}

export interface ManifestValidationSummary {
  valid: boolean;
  roundTripVerified: boolean;
  byteLength: number;
  errors: string[];
  warnings: string[];
  stats: {
    serversCount: number;
    channelsCount: number;
    streamsCount: number;
    vodCount: number;
    seriesCount: number;
    subscriptionsCount: number;
    devicesCount: number;
    approvedDevicesCount: number;
    clampedDevicesCount: number;
    expirationConflictsCount: number;
    leakedCredentialMatchesCount: number;
    emptyLogoCount: number;
    unknownQualityCount: number;
  };
}
