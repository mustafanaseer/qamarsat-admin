import type { AdminPermissions, ServerType, StreamQuality } from './types';

export const SUPER_ADMIN_EMAIL = 'mustafanaseer5@gmail.com';
export const DIRECT_ADMIN_PATH = '/admin';

export const FULL_PERMISSIONS: AdminPermissions = {
  servers: true,
  channels: true,
  devices: true,
  subscriptions: true,
  logs: true,
  admins: true,
};

export const DEFAULT_ADMIN_PERMISSIONS: AdminPermissions = {
  servers: true,
  channels: true,
  devices: true,
  subscriptions: true,
  logs: true,
  admins: false,
};

export const DEFAULT_EDITOR_PERMISSIONS: AdminPermissions = {
  servers: false,
  channels: true,
  devices: false,
  subscriptions: false,
  logs: true,
  admins: false,
};

export const QUALITY_RANK: Record<StreamQuality, number> = {
  '4K': 4,
  FHD: 3,
  HD: 2,
  SD: 1,
  UNKNOWN: 0,
};

export const MAX_LEN = {
  id: 128,
  email: 160,
  name: 160,
  url: 1024,
  username: 128,
  password: 128,
  category: 100,
  reason: 500,
  notes: 1000,
  platform: 64,
  model: 120,
} as const;

export interface SeedServerTemplate {
  id: string;
  name: string;
  baseUrl: string;
  m3uUrl?: string;
  username: string;
  password: string;
  type: ServerType;
  priority: number;
}

export const INITIAL_SERVERS: SeedServerTemplate[] = [];

export const FAILOVER_TEMP_DISABLE_SECONDS = 60;
export const FAILOVER_THRESHOLD_FOR_TEMP_DISABLE = 3;
export const FAILOVER_SCORE_PENALTY = 15;
