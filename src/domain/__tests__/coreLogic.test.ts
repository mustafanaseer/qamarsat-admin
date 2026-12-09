import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectQuality,
  normalizeChannelName,
  slugifyChannelKey,
} from '../channelNormalizer';
import {
  inspectUpstreamResponseText,
  parseChannelsAuto,
  parseM3UPlaylist,
  parseXtreamJson,
  parseXtreamVodJson,
} from '../playlistParser';
import {
  normalizeUpstreamUrl,
  parseServerFromUrl,
  parseServersFromText,
} from '../serverImportParser';
import {
  computeFailoverImpact,
  resolvePlaybackCandidates,
} from '../playbackResolver';
import { evaluateDeviceAccess } from '../deviceAccessEvaluator';
import { canModifyAdminTarget, getEffectivePermissions } from '../rbac';
import type {
  AdminRecord,
  ChannelRecord,
  ChannelStreamRecord,
  DeviceRecord,
  ServerRecord,
  SubscriptionRecord,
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


