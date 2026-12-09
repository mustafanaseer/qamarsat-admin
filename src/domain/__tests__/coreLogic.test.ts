import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectQuality,
  normalizeChannelName,
  normalizeLogoUrl,
  redactCredentialsInUrl,
  slugifyChannelKey,
} from '../channelNormalizer';
import {
  inspectUpstreamResponseText,
  parseChannelsAuto,
  parseM3UPlaylist,
  parseXtreamJson,
  parseXtreamSeriesJson,
  parseXtreamVodJson,
} from '../playlistParser';
import {
  buildProtectedCredentialsBundle,
  buildQamarSatManifest,
  buildSplitQamarSatExports,
} from '../qamarManifestBuilder';
import {
  migrateLegacyPublicManifest,
  serializeVerifiedJson,
  validateQamarSatManifest,
} from '../qamarManifestValidator';
import {
  normalizeUpstreamUrl,
  parseServerFromUrl,
  parseServersFromText,
} from '../serverImportParser';
import {
  computeFailoverImpact,
  resolvePlaybackCandidates,
} from '../playbackResolver';
import {
  clampDeviceExpiration,
  evaluateDeviceAccess,
} from '../deviceAccessEvaluator';
import { canModifyAdminTarget, getEffectivePermissions } from '../rbac';
import type {
  AdminRecord,
  ChannelRecord,
  ChannelStreamRecord,
  DeviceRecord,
  SeriesItemRecord,
  ServerRecord,
  SubscriptionRecord,
  TombstoneRecord,
  VodItemRecord,
} from '../types';

test('normalizeChannelName unifies prefixes, qualities, symbols, and Arabic variants', () => {
  const a = normalizeChannelName('AR: [4K] beIN Sports 1 HD HEVC');
  const b = normalizeChannelName('|SA| - beIN Sports 1 FHD (1080p)');
  assert.equal(a, b);
  assert.equal(a, 'bein sports 1');

  const ar1 = normalizeChannelName('AR: قناة الجزيرة الإخبارية FHD');
  const ar2 = normalizeChannelName('قناة الجزيره الاخبارية [HD]');
  assert.equal(ar1, ar2);
  assert.equal(slugifyChannelKey(ar1), slugifyChannelKey(ar2));
  assert.match(slugifyChannelKey(ar1), /^[a-zA-Z0-9_-]+$/);
});

test('detectQuality identifies 4K, FHD, HD, SD, and UNKNOWN', () => {
  assert.equal(detectQuality('beIN Sports 4K UHD'), '4K');
  assert.equal(detectQuality('MBC 1 FHD 1080p'), 'FHD');
  assert.equal(detectQuality('Al Arabiya HD'), 'HD');
  assert.equal(detectQuality('News SD 480p'), 'SD');
  assert.equal(detectQuality('Radio Channel'), 'UNKNOWN');
});

test('parseM3UPlaylist extracts valid entries and rejects incomplete lines or get.php URLs', () => {
  const sample = `#EXTM3U
#EXTINF:-1 tvg-id="bein1" tvg-name="beIN Sports 1" tvg-logo="https://img.example/bein1.png" group-title="Sports",AR: beIN Sports 1 FHD
http://example.com:80/live/user/pass/101.ts
#EXTINF:-1 group-title="Broken",
http://example.com:80/live/user/pass/999.ts
http://example.com:80/get.php?username=u&password=p&type=m3u_plus
#EXTINF:-1 group-title="News",Al Jazeera 4K
https://example.com/live/user/pass/102.m3u8
`;
  const parsed = parseM3UPlaylist(sample);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].normalizedKey, 'bein sports 1');
  assert.equal(parsed[0].quality, 'FHD');
  assert.equal(parsed[0].category, 'Sports');
  assert.equal(parsed[1].quality, '4K');
  assert.equal(parsed[1].category, 'News');
});

test('parseXtreamJson builds .ts stream URLs and parseXtreamVodJson builds movie URLs', () => {
  const parsed = parseXtreamJson(
    [
      {
        stream_id: 551,
        name: 'UK: Sky Sports Main Event 4K',
        category_id: 12,
        stream_icon: 'https://logo.example/sky.png',
      },
    ],
    'http://012026.online:2086/',
    'user1',
    'pass1',
    { '12': 'UK Sports' }
  );
  assert.equal(parsed.length, 1);
  assert.equal(
    parsed[0].streamUrl,
    'http://012026.online:2086/live/user1/pass1/551.ts'
  );
  assert.equal(parsed[0].category, 'UK Sports');
  assert.equal(parsed[0].normalizedKey, 'sky sports main event');
  assert.equal(parsed[0].quality, '4K');

  const vod = parseXtreamVodJson(
    [
      {
        stream_id: 902,
        name: 'Inception (2010)',
        category_id: 7,
        stream_icon: 'https://logo.example/inc.jpg',
        container_extension: 'mkv',
      },
    ],
    'http://vipxtv.net:80',
    'sabry01006507630',
    'sabry010023143',
    { '7': 'أفلام أجنبية' }
  );
  assert.equal(vod.length, 1);
  assert.equal(vod[0].streamUrl, 'http://vipxtv.net:80/movie/sabry01006507630/sabry010023143/902.mkv');
  assert.equal(vod[0].category, 'أفلام أجنبية');
});

test('inspectUpstreamResponseText flags HTML/Cloudflare error pages before JSON.parse', () => {
  const htmlRes = inspectUpstreamResponseText('<html><body>502 Bad Gateway</body></html>');
  assert.equal(htmlRes.ok, false);
  assert.equal(htmlRes.kind, 'html');
  assert.equal(parseChannelsAuto('<html><body>Blocked</body></html>').length, 0);
});

test('resolvePlaybackCandidates enforces preferred server -> same-server backups -> other servers, excluding temp-disabled', () => {
  const nowMs = Date.parse('2026-12-08T12:00:00Z');
  const servers: ServerRecord[] = [
    {
      id: 'srv1',
      name: 'Server 1',
      baseUrl: 'http://s1.test',
      username: 'u',
      password: 'p',
      type: 'm3u',
      priority: 1,
      isActive: true,
      lastSyncAt: null,
      lastStatus: 'online',
      failCount: 0,
      tempDisabledUntil: null,
      updatedAt: '2026-12-08T00:00:00Z',
    },
    {
      id: 'srv2',
      name: 'Server 2 (Preferred)',
      baseUrl: 'http://s2.test',
      username: 'u',
      password: 'p',
      type: 'm3u',
      priority: 2,
      isActive: true,
      lastSyncAt: null,
      lastStatus: 'online',
      failCount: 0,
      tempDisabledUntil: null,
      updatedAt: '2026-12-08T00:00:00Z',
    },
    {
      id: 'srv3',
      name: 'Server 3 (Temp Disabled)',
      baseUrl: 'http://s3.test',
      username: 'u',
      password: 'p',
      type: 'xtream',
      priority: 3,
      isActive: true,
      lastSyncAt: null,
      lastStatus: 'error',
      failCount: 6,
      tempDisabledUntil: '2026-12-08T12:01:00Z',
      updatedAt: '2026-12-08T00:00:00Z',
    },
  ];

  const channel: ChannelRecord = {
    id: 'ch_bein1',
    name: 'beIN Sports 1',
    normalizedKey: 'bein sports 1',
    category: 'Sports',
    logoUrl: '',
    preferredServerId: 'srv2',
    isActive: true,
    updatedAt: '2026-12-08T00:00:00Z',
  };

  const streams: ChannelStreamRecord[] = [
    {
      id: 'st_s1_4k',
      channelId: 'ch_bein1',
      serverId: 'srv1',
      streamUrl: 'http://s1.test/4k.m3u8',
      rawTitle: 'beIN Sports 1 4K',
      quality: '4K',
      priorityScore: 100,
      isHealthy: true,
      lastError: null,
      lastCheckedAt: null,
      updatedAt: '2026-12-08T00:00:00Z',
    },
    {
      id: 'st_s2_hd',
      channelId: 'ch_bein1',
      serverId: 'srv2',
      streamUrl: 'http://s2.test/hd.m3u8',
      rawTitle: 'beIN Sports 1 HD',
      quality: 'HD',
      priorityScore: 90,
      isHealthy: true,
      lastError: null,
      lastCheckedAt: null,
      updatedAt: '2026-12-08T00:00:00Z',
    },
    {
      id: 'st_s2_fhd',
      channelId: 'ch_bein1',
      serverId: 'srv2',
      streamUrl: 'http://s2.test/fhd.m3u8',
      rawTitle: 'beIN Sports 1 FHD',
      quality: 'FHD',
      priorityScore: 95,
      isHealthy: true,
      lastError: null,
      lastCheckedAt: null,
      updatedAt: '2026-12-08T00:00:00Z',
    },
    {
      id: 'st_s3_4k',
      channelId: 'ch_bein1',
      serverId: 'srv3',
      streamUrl: 'http://s3.test/4k.m3u8',
      rawTitle: 'beIN Sports 1 4K',
      quality: '4K',
      priorityScore: 100,
      isHealthy: true,
      lastError: null,
      lastCheckedAt: null,
      updatedAt: '2026-12-08T00:00:00Z',
    },
  ];

  const manifest = resolvePlaybackCandidates({ channel, streams, servers, nowMs });
  assert.equal(manifest.allowed, true);
  assert.equal(manifest.excludedDisabledCount, 1);
  assert.deepEqual(
    manifest.candidates.map((c) => [c.streamId, c.tier]),
    [
      ['st_s2_fhd', 1],
      ['st_s2_hd', 2],
      ['st_s1_4k', 3],
    ]
  );
});

test('computeFailoverImpact lowers score and triggers 60s temp disable on threshold', () => {
  const nowMs = Date.parse('2026-12-08T12:00:00Z');
  const res = computeFailoverImpact({
    currentPriorityScore: 100,
    currentStreamFailCount: 2,
    currentServerFailCount: 5,
    nowMs,
  });
  assert.equal(res.nextPriorityScore, 85);
  assert.equal(res.streamHealthy, false);
  assert.equal(res.streamTempDisabledUntil, '2026-12-08T12:01:00.000Z');
  assert.equal(res.serverTempDisabledUntil, '2026-12-08T12:01:00.000Z');
});

test('evaluateDeviceAccess enforces active status, expiration, subscription validity, and maxDevices', () => {
  const nowMs = Date.parse('2026-12-08T12:00:00Z');
  const activeSub: SubscriptionRecord = {
    id: 'sub_1',
    label: 'باقة العائلة',
    planType: 'annual',
    maxDevices: 2,
    startsAt: '2026-01-01T00:00:00Z',
    expiresAt: '2027-01-01T00:00:00Z',
    status: 'active',
    notes: '',
    updatedAt: '2026-12-08T00:00:00Z',
  };

  const activeDev: DeviceRecord = {
    deviceId: 'dev_1',
    deviceName: 'Living Room TV',
    platform: 'Android TV',
    model: 'Shield',
    subscriptionId: 'sub_1',
    status: 'active',
    expiresAt: '2027-01-01T00:00:00Z',
    blockReason: '',
    lastSeenAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
  };

  assert.equal(
    evaluateDeviceAccess({
      device: activeDev,
      subscription: activeSub,
      activeDevicesInSubscriptionCount: 2,
      nowMs,
    }).allowed,
    true
  );

  const overLimit = evaluateDeviceAccess({
    device: activeDev,
    subscription: activeSub,
    activeDevicesInSubscriptionCount: 2,
    isActivating: true,
    nowMs,
  });
  assert.equal(overLimit.allowed, false);
  assert.equal(overLimit.reasonCode, 'MAX_DEVICES_EXCEEDED');
  assert.equal(overLimit.paywallRequired, true);

  const suspended = evaluateDeviceAccess({
    device: { ...activeDev, status: 'suspended', blockReason: 'اشتراك غير مسدد' },
    subscription: activeSub,
    nowMs,
  });
  assert.equal(suspended.allowed, false);
  assert.equal(suspended.userMessage, 'اشتراك غير مسدد');

  const expiredSub = evaluateDeviceAccess({
    device: activeDev,
    subscription: { ...activeSub, expiresAt: '2026-12-01T00:00:00Z' },
    nowMs,
  });
  assert.equal(expiredSub.allowed, false);
  assert.equal(expiredSub.reasonCode, 'SUBSCRIPTION_EXPIRED');
});

test('Super Admin mustafanaseer5@gmail.com cannot be modified or stripped of permissions', () => {
  const superAdmin: AdminRecord = {
    id: 'mustafanaseer5@gmail.com',
    email: 'mustafanaseer5@gmail.com',
    role: 'super_admin',
    permissions: {
      servers: false,
      channels: false,
      devices: false,
      subscriptions: false,
      logs: false,
      admins: false,
    },
    isActive: true,
    addedBy: 'system',
    createdAt: '2026-12-08T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
  };

  const otherAdmin: AdminRecord = {
    id: 'other@example.com',
    email: 'other@example.com',
    role: 'admin',
    permissions: {
      servers: true,
      channels: true,
      devices: true,
      subscriptions: true,
      logs: true,
      admins: true,
    },
    isActive: true,
    addedBy: 'mustafanaseer5@gmail.com',
    createdAt: '2026-12-08T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
  };

  assert.equal(getEffectivePermissions(superAdmin).admins, true);
  assert.equal(canModifyAdminTarget(otherAdmin, 'mustafanaseer5@gmail.com'), false);
  assert.equal(canModifyAdminTarget(superAdmin, 'other@example.com'), true);
});

test('parseServerFromUrl and parseServersFromText support URLs, key-value lines, pipe host|user|pass|name, consecutive lines, and JSON', () => {
  assert.equal(
    normalizeUpstreamUrl('https://line.rochdi-4k.pro:80/get.php?username=a&password=b'),
    'http://line.rochdi-4k.pro/get.php?username=a&password=b'
  );

  const fromUrl = parseServerFromUrl(
    'http://amigo8k.org:8080/get.php?username=u1&password=p1&type=m3u_plus',
    { name: 'Amigo' }
  );
  assert.ok(fromUrl);
  assert.equal(fromUrl.username, 'u1');
  assert.equal(fromUrl.password, 'p1');
  assert.equal(fromUrl.type, 'm3u');

  const multiText = `
سيرفر 1: http://line.rochdi-4k.pro:80 | Username: kaltrimhoxhaj | Password: 23403C | رابط M3U Plus: https://line.rochdi-4k.pro:80/get.php?username=kaltrimhoxhaj&password=23403C&type=m3u_plus
Backup Xtream | http://012026.online:2086 | xVanIPkcOJ | GgwZ8N8DFn | xtream | 3
http://amigo8k.org:8080/get.php?username=mKWEgGB3&password=sZzYemh&type=m3u_plus
http://vipxtv.net:80 | sabry01006507630 | sabry010023143 | سيرفر VIP
`;
  const servers = parseServersFromText(multiText);
  assert.equal(servers.length, 4);
  assert.equal(servers[0].m3uUrl?.startsWith('http://line.rochdi-4k.pro'), true);
  assert.equal(servers[1].type, 'xtream');
  assert.equal(servers[2].username, 'mKWEgGB3');
  assert.equal(servers[3].name, 'سيرفر VIP');
  assert.equal(servers[3].username, 'sabry01006507630');
  assert.equal(servers[3].password, 'sabry010023143');
  assert.equal(servers[3].type, 'xtream');

  const consecutiveLines = `
http://vipxtv.net:80
username=sabry01006507630
password=sabry010023143

سيرفر الثاني
Host: http://s2.example.net:8080
Username: demo_user
Password: demo_pass
`;
  const blockServers = parseServersFromText(consecutiveLines, 10);
  assert.equal(blockServers.length, 2);
  assert.equal(blockServers[0].baseUrl, 'http://vipxtv.net');
  assert.equal(blockServers[0].username, 'sabry01006507630');
  assert.equal(blockServers[0].password, 'sabry010023143');
  assert.equal(blockServers[0].priority, 10);
  assert.equal(blockServers[1].name, 'سيرفر الثاني');
  assert.equal(blockServers[1].baseUrl, 'http://s2.example.net:8080');
  assert.equal(blockServers[1].priority, 11);
});

test('parseChannelsAuto handles pipe-delimited, CSV, JSON, and valid stream URLs while ignoring get.php', () => {
  const bulk = `
beIN Sports 1 4K | http://s1.test/live/101.m3u8 | رياضة | 4K
MBC 1, http://s1.test/live/102.ts, ترفيه, FHD
http://s1.test/get.php?username=u&password=p&type=m3u_plus
http://s1.test/live/aljazeera.m3u8
`;
  const items = parseChannelsAuto(bulk);
  assert.equal(items.length, 3);
  assert.equal(items[0].normalizedKey, 'bein sports 1');
  assert.equal(items[0].quality, '4K');
  assert.equal(items[1].category, 'ترفيه');
  assert.equal(items[1].quality, 'FHD');
  assert.equal(items[2].cleanName, 'aljazeera');
});

test('parseXtreamSeriesJson builds series info endpoints and category mapping', () => {
  const series = parseXtreamSeriesJson(
    [
      {
        series_id: 404,
        name: 'Breaking Bad',
        category_id: 9,
        cover: 'https://img.example/bb.jpg',
        rating: '9.5',
      },
      {
        series_id: 405,
        name: 'get.php',
      },
    ],
    'http://vipxtv.net:80/',
    'u1',
    'p1',
    { '9': 'مسلسلات أجنبية' }
  );
  assert.equal(series.length, 1);
  assert.equal(series[0].seriesId, '404');
  assert.equal(series[0].category, 'مسلسلات أجنبية');
  assert.equal(series[0].rating, '9.5');
  assert.equal(
    series[0].infoUrl,
    'http://vipxtv.net:80/player_api.php?username=u1&password=p1&action=get_series_info&series_id=404'
  );
});

test('buildQamarSatManifest emits version, active servers/channels/VOD/series, devices, and deletion tombstones', () => {
  const nowMs = Date.parse('2026-12-09T12:00:00Z');
  const servers: ServerRecord[] = [
    {
      id: 'srv_active',
      name: 'Main Server',
      baseUrl: 'http://vipxtv.net',
      username: 'u1',
      password: 'p1',
      type: 'xtream',
      priority: 1,
      isActive: true,
      lastSyncAt: '2026-12-09T10:00:00Z',
      lastStatus: 'online',
      failCount: 0,
      tempDisabledUntil: null,
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];
  const channels: ChannelRecord[] = [
    {
      id: 'ch_1',
      name: 'beIN Sports 1',
      normalizedKey: 'bein sports 1',
      category: 'رياضة',
      logoUrl: '',
      preferredServerId: 'srv_active',
      isActive: true,
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];
  const streams: ChannelStreamRecord[] = [
    {
      id: 'st_1',
      channelId: 'ch_1',
      serverId: 'srv_active',
      serverName: 'Main Server',
      streamUrl: 'http://vipxtv.net/live/u1/p1/10.ts',
      rawTitle: 'beIN Sports 1 FHD',
      quality: 'FHD',
      priorityScore: 90,
      isHealthy: true,
      lastError: null,
      lastCheckedAt: null,
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];
  const vodItems: VodItemRecord[] = [
    {
      id: 'vod_1',
      serverId: 'srv_active',
      serverName: 'Main Server',
      name: 'Movie 1',
      category: 'أفلام',
      logoUrl: '',
      streamUrl: 'http://vipxtv.net/movie/u1/p1/55.mp4',
      containerExtension: 'mp4',
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];
  const seriesItems: SeriesItemRecord[] = [
    {
      id: 'ser_1',
      serverId: 'srv_active',
      serverName: 'Main Server',
      seriesId: '404',
      name: 'Series 1',
      category: 'مسلسلات',
      coverUrl: '',
      infoUrl: 'http://vipxtv.net/player_api.php?username=u1&password=p1&action=get_series_info&series_id=404',
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];
  const tombstones: TombstoneRecord[] = [
    {
      id: 'srv_deleted',
      kind: 'server',
      serverId: 'srv_deleted',
      status: 'deleted',
      deletedAt: '2026-12-09T11:00:00Z',
    },
    {
      id: 'ch_removed',
      kind: 'channel',
      serverId: 'srv_active',
      status: 'deleted',
      deletedAt: '2026-12-09T11:05:00Z',
    },
    // Re-added channel ch_1 should automatically be excluded from deletedItemIds
    {
      id: 'ch_1',
      kind: 'channel',
      serverId: 'srv_active',
      status: 'deleted',
      deletedAt: '2026-12-09T09:00:00Z',
    },
  ];
  const subscriptions: SubscriptionRecord[] = [
    {
      id: 'sub_1',
      label: 'VIP',
      planType: 'annual',
      maxDevices: 2,
      startsAt: '2026-01-01T00:00:00Z',
      expiresAt: '2027-01-01T00:00:00Z',
      status: 'active',
      notes: '',
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];
  const devices: DeviceRecord[] = [
    {
      deviceId: 'dev_ok',
      deviceName: 'Qamar Box 1',
      platform: 'Android TV',
      model: 'Xiaomi',
      subscriptionId: 'sub_1',
      status: 'active',
      expiresAt: '2027-01-01T00:00:00Z',
      blockReason: '',
      lastSeenAt: null,
      createdAt: '2026-12-09T08:00:00Z',
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];

  const manifest = buildQamarSatManifest({
    version: 7,
    servers,
    channels,
    streams,
    vodItems,
    seriesItems,
    tombstones,
    devices,
    subscriptions,
    nowMs,
  });

  assert.equal(manifest.app, 'qamar_sat');
  assert.equal(manifest.version, 7);
  assert.equal(manifest.credentialsSeparated, true);
  assert.equal(manifest.servers.length, 1);
  assert.equal(manifest.servers[0].host, 'http://vipxtv.net');
  assert.equal(manifest.servers[0].credentialsProtected, true);
  assert.equal('username' in (manifest.servers[0] as unknown as Record<string, unknown>), false);
  assert.equal('password' in (manifest.servers[0] as unknown as Record<string, unknown>), false);
  assert.equal('endpoints' in (manifest.servers[0] as unknown as Record<string, unknown>), false);
  assert.equal(manifest.channels.length, 1);
  assert.equal(manifest.channels[0].streams[0].streamUrl.includes('PROTECTED'), true);
  assert.equal(manifest.vodItems.length, 1);
  assert.equal(manifest.vodItems[0].streamUrl.includes('PROTECTED'), true);
  assert.equal(manifest.seriesItems.length, 1);
  assert.equal(manifest.seriesItems[0].infoUrl.includes('PROTECTED'), true);
  assert.deepEqual(manifest.deletedServerIds, ['srv_deleted']);
  assert.deepEqual(manifest.deletedItemIds, ['ch_removed']);
  assert.equal(manifest.summary.approvedDevicesCount, 1);

  const protectedBundle = buildProtectedCredentialsBundle({
    version: 7,
    servers,
    streams,
    vodItems,
    seriesItems,
    nowMs,
  });
  assert.equal(protectedBundle.servers[0].username, 'u1');
  assert.equal(protectedBundle.servers[0].password, 'p1');
  assert.equal(
    protectedBundle.servers[0].endpoints.seriesUrl.includes('action=get_series'),
    true
  );
  assert.equal(protectedBundle.streamUrlsById['st_1'], 'http://vipxtv.net/live/u1/p1/10.ts');
  assert.equal(protectedBundle.vodUrlsById['vod_1'], 'http://vipxtv.net/movie/u1/p1/55.mp4');
});

test('clampDeviceExpiration and evaluateDeviceAccess prevent device.expiresAt from exceeding subscription.expiresAt', () => {
  const clamped = clampDeviceExpiration(
    '2028-05-01T00:00:00.000Z',
    '2027-01-01T00:00:00.000Z'
  );
  assert.equal(clamped.wasClamped, true);
  assert.equal(clamped.expiresAt, '2027-01-01T00:00:00.000Z');

  const sub: SubscriptionRecord = {
    id: 'sub_cap',
    label: 'باقة سنوية',
    planType: 'annual',
    maxDevices: 3,
    startsAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2027-01-01T00:00:00.000Z',
    status: 'active',
    notes: '',
    updatedAt: '2026-12-09T00:00:00.000Z',
  };
  const devExceeding: DeviceRecord = {
    deviceId: 'dev_cap',
    deviceName: 'Bedroom TV',
    platform: 'Android TV',
    model: 'MiBox',
    subscriptionId: 'sub_cap',
    status: 'active',
    expiresAt: '2029-12-31T23:59:59.000Z',
    blockReason: '',
    lastSeenAt: null,
    createdAt: '2026-12-09T00:00:00.000Z',
    updatedAt: '2026-12-09T00:00:00.000Z',
  };

  const evalRes = evaluateDeviceAccess({
    device: devExceeding,
    subscription: sub,
    activeDevicesInSubscriptionCount: 1,
    nowMs: Date.parse('2026-12-09T12:00:00Z'),
  });
  assert.equal(evalRes.allowed, true);
  assert.equal(evalRes.clampedBySubscription, true);
  assert.equal(evalRes.expiresAt, sub.expiresAt);
});

test('validateQamarSatManifest detects credential leaks & expiration conflicts while verifying split JSON round-trip', () => {
  const nowMs = Date.parse('2026-12-09T12:00:00Z');
  const servers: ServerRecord[] = [
    {
      id: 'srv_sec',
      name: 'VIP Server',
      baseUrl: 'http://vipxtv.net:8080',
      username: 'secretUser99',
      password: 'secretPassWord88',
      type: 'xtream',
      priority: 1,
      isActive: true,
      lastSyncAt: null,
      lastStatus: 'online',
      failCount: 0,
      tempDisabledUntil: null,
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];
  const channels: ChannelRecord[] = [
    {
      id: 'ch_nolink_logo',
      name: 'Channel B',
      normalizedKey: 'channel b',
      category: 'ترفيه',
      logoUrl: 'null',
      preferredServerId: 'srv_sec',
      isActive: true,
      updatedAt: '2026-12-09T10:00:00Z',
    },
    {
      id: 'ch_with_logo',
      name: 'Channel A',
      normalizedKey: 'channel a',
      category: 'ترفيه',
      logoUrl: 'https://cdn.example/logo.png',
      preferredServerId: 'srv_sec',
      isActive: true,
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];
  const streams: ChannelStreamRecord[] = [
    {
      id: 'st_unknown_url',
      channelId: 'ch_nolink_logo',
      serverId: 'srv_sec',
      streamUrl: 'http://vipxtv.net:8080/live/secretUser99/secretPassWord88/500.ts',
      rawTitle: 'Channel B',
      quality: 'UNKNOWN',
      priorityScore: 70,
      isHealthy: true,
      lastError: null,
      lastCheckedAt: null,
      updatedAt: '2026-12-09T10:00:00Z',
    },
    {
      id: 'st_hinted_1080',
      channelId: 'ch_with_logo',
      serverId: 'srv_sec',
      streamUrl: 'http://vipxtv.net:8080/live/secretUser99/secretPassWord88/1080p/501.ts',
      rawTitle: 'Channel A',
      quality: 'UNKNOWN',
      priorityScore: 75,
      isHealthy: true,
      lastError: null,
      lastCheckedAt: null,
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];
  const subscriptions: SubscriptionRecord[] = [
    {
      id: 'sub_1',
      label: 'Standard',
      planType: 'monthly',
      maxDevices: 2,
      startsAt: '2026-12-01T00:00:00Z',
      expiresAt: '2026-12-31T23:59:59Z',
      status: 'active',
      notes: '',
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];
  const devices: DeviceRecord[] = [
    {
      deviceId: 'dev_over',
      deviceName: 'TV Over',
      platform: 'Android',
      model: 'TV',
      subscriptionId: 'sub_1',
      status: 'active',
      expiresAt: '2028-01-01T00:00:00Z',
      blockReason: '',
      lastSeenAt: null,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];

  const manifest = buildQamarSatManifest({
    version: 12,
    servers,
    channels,
    streams,
    vodItems: [],
    seriesItems: [],
    tombstones: [],
    devices,
    subscriptions,
    nowMs,
  });

  // Channel A (valid logo + inferred FHD from /1080p/) sorts before Channel B ('null' logo + UNKNOWN)
  assert.equal(manifest.channels[0].id, 'ch_with_logo');
  assert.equal(manifest.channels[0].streams[0].quality, 'FHD');
  assert.equal(manifest.channels[1].logoUrl, '');

  const validation = validateQamarSatManifest(manifest, servers);
  assert.equal(validation.valid, true);
  assert.equal(validation.roundTripVerified, true);
  assert.equal(validation.stats.leakedCredentialMatchesCount, 0);
  assert.equal(validation.stats.expirationConflictsCount, 0);
  assert.equal(validation.stats.clampedDevicesCount, 1);
  assert.equal(validation.stats.emptyLogoCount, 1);
  assert.equal(validation.stats.unknownQualityCount, 1);

  // Split exports & JSON.parse round-trip
  const split = buildSplitQamarSatExports(manifest);
  const coreJson = serializeVerifiedJson(split.core, false);
  const streamsJson = serializeVerifiedJson(split.channelsAndStreams, false);
  const libraryJson = serializeVerifiedJson(split.library, false);
  assert.equal(coreJson.verified, true);
  assert.equal(streamsJson.verified, true);
  assert.equal(libraryJson.verified, true);
  assert.equal(coreJson.parsed.part, 'core');
  assert.equal(streamsJson.parsed.channelsCount, 2);

  // Force a credential leak into a tampered manifest copy and ensure validator flags it in warnings
  const tampered = JSON.parse(JSON.stringify(manifest)) as typeof manifest;
  tampered.channels[0].streams[0].streamUrl =
    'http://vipxtv.net:8080/live/secretUser99/secretPassWord88/501.ts';
  const failedValidation = validateQamarSatManifest(tampered, servers);
  assert.equal(failedValidation.roundTripVerified, true);
  assert.ok(failedValidation.stats.leakedCredentialMatchesCount > 0);
  assert.equal(
    failedValidation.warnings.some((w) => w.includes('تسرب أمني')),
    true
  );
});

test('detectQuality URL fallback, normalizeLogoUrl, and redactCredentialsInUrl work cleanly', () => {
  assert.equal(detectQuality('News Channel', 'http://cdn.test/hls/720p/live.m3u8'), 'HD');
  assert.equal(normalizeLogoUrl('null'), '');
  assert.equal(normalizeLogoUrl('https://img.test/a.png'), 'https://img.test/a.png');
  const redacted = redactCredentialsInUrl(
    'http://host.test:80/live/myUser/myPass/123.ts',
    'myUser',
    'myPass'
  );
  assert.equal(redacted.includes('myUser'), false);
  assert.equal(redacted.includes('myPass'), false);
});

test('migrateLegacyPublicManifest sanitizes legacy v5 manifest credentials and clamps device expirations', () => {
  const legacyRaw = {
    app: 'qamar_sat',
    schemaVersion: 2,
    version: 5,
    updatedAt: '2026-12-09T17:53:37.513Z',
    summary: {
      activeServersCount: 1,
      activeChannelsCount: 1,
      activeStreamsCount: 1,
      vodCount: 0,
      seriesCount: 0,
      deletedServersCount: 0,
      deletedItemsCount: 0,
      approvedSubscriptionsCount: 1,
      approvedDevicesCount: 1,
    },
    authSummary: {
      subscriptions: [
        {
          id: 'sub_1',
          label: 'سنوي',
          planType: 'عائلي',
          status: 'active',
          maxDevices: 5,
          startsAt: '2026-12-09T02:55:24.671Z',
          expiresAt: '2027-12-09T02:55:24.671Z',
          updatedAt: '2026-12-09T03:35:46.400Z',
        },
      ],
      devices: [
        {
          allowed: true,
          reasonCode: 'ALLOWED',
          userMessage: 'ok',
          deviceId: 'dev_1',
          deviceStatus: 'active',
          expiresAt: '2027-12-31T23:59:59.000Z',
          blockReason: '',
          paywallRequired: false,
          subscriptionId: 'sub_1',
          subscriptionStatus: 'active',
          maxDevices: 5,
          deviceName: 'TV',
          platform: 'android',
          model: 'Box',
          rawStatus: 'active',
        },
      ],
    },
    servers: [
      {
        serverId: 'srv_1',
        name: 'VIP',
        status: 'active',
        type: 'xtream',
        priority: 1,
        baseUrl: 'http://vipxtv.net',
        username: 'secretUserLegacy',
        password: 'secretPassLegacy',
        m3uUrl: 'http://vipxtv.net/get.php?username=secretUserLegacy&password=secretPassLegacy',
        endpoints: {
          liveCategoriesUrl: 'http://vipxtv.net/player_api.php?username=secretUserLegacy&password=secretPassLegacy&action=get_live_categories',
          liveStreamsUrl: '',
          vodCategoriesUrl: '',
          vodStreamsUrl: '',
          seriesCategoriesUrl: '',
          seriesUrl: '',
          m3uUrl: '',
        },
        channelCount: 1,
        vodCount: 0,
        seriesCount: 0,
        updatedAt: '2026-12-09T17:53:37.368Z',
      },
    ],
    channels: [
      {
        id: 'ch_1',
        name: 'Channel 1',
        normalizedKey: 'channel 1',
        category: 'Sports',
        logoUrl: '',
        preferredServerId: 'srv_1',
        status: 'active',
        updatedAt: '2026-12-09T17:53:37.368Z',
        streams: [
          {
            id: 'st_1',
            serverId: 'srv_1',
            serverName: 'VIP',
            streamUrl: 'http://vipxtv.net/live/secretUserLegacy/secretPassLegacy/123.ts',
            rawTitle: 'Channel 1 FHD',
            quality: 'FHD',
            priorityScore: 90,
            isHealthy: true,
          },
        ],
      },
    ],
    vodItems: [],
    seriesItems: [],
    deletedServerIds: [],
    deletedItemIds: [],
    tombstones: [],
  };

  const migrated = migrateLegacyPublicManifest(legacyRaw);
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.publicManifest.authSummary.devices[0].expiresAt, '2027-12-09T02:55:24.671Z');
  assert.equal(migrated.publicManifest.authSummary.devices[0].clampedBySubscription, true);
  assert.equal('username' in (migrated.publicManifest.servers[0] as unknown as Record<string, unknown>), false);
  assert.ok(migrated.extractedCredentials);
  assert.equal(migrated.extractedCredentials.servers[0].username, 'secretUserLegacy');

  const check = validateQamarSatManifest(migrated.publicManifest);
  assert.equal(check.valid, true);
  assert.equal(check.stats.expirationConflictsCount, 0);
  assert.equal(check.stats.leakedCredentialMatchesCount, 0);
});



