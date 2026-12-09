import crypto from 'node:crypto';
import express from 'express';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import {
  inspectUpstreamResponseText,
  parseM3UPlaylist,
  parseXtreamCategories,
  parseXtreamJson,
  parseXtreamSeriesJson,
  parseXtreamVodJson,
} from './src/domain/playlistParser';
import { buildSplitQamarSatExports } from './src/domain/qamarManifestBuilder';
import {
  migrateLegacyPublicManifest,
  serializeVerifiedJson,
  validateQamarSatManifest,
} from './src/domain/qamarManifestValidator';
import type {
  QamarSatManifest,
  QamarSatProtectedCredentialsBundle,
} from './src/domain/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLISHED_DATA_DIR = path.resolve(__dirname, '.data');

function resolveDataFile(filename: string): string {
  const safeName = path.basename(filename);
  const resolved = path.resolve(PUBLISHED_DATA_DIR, safeName);
  if (!resolved.startsWith(PUBLISHED_DATA_DIR + path.sep)) {
    throw new Error('مسار التخزين غير مصرح به.');
  }
  return resolved;
}

const PUBLISHED_MANIFEST_PATH = resolveDataFile('qamar-sat-published.json');
const PROTECTED_CREDS_PATH = resolveDataFile('qamar-sat-credentials.enc.json');

// AES-256-GCM encryption key initialization (Environment variable or auto-persisted local key)
const KEY_FILE_PATH = resolveDataFile('qamar-secret.key');
function loadOrGenerateEncryptionKey(): Buffer {
  const configuredSecret = (process.env.QAMAR_CONFIG_SECRET || '').trim();
  if (configuredSecret) {
    return crypto.createHash('sha256').update(configuredSecret).digest();
  }
  try {
    if (!fs.existsSync(PUBLISHED_DATA_DIR)) {
      fs.mkdirSync(PUBLISHED_DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(KEY_FILE_PATH)) {
      const existingKeyHex = fs.readFileSync(KEY_FILE_PATH, 'utf-8').trim();
      if (existingKeyHex.length === 64) {
        return Buffer.from(existingKeyHex, 'hex');
      }
    }
    const newKey = crypto.randomBytes(32);
    fs.writeFileSync(KEY_FILE_PATH, newKey.toString('hex'), { mode: 0o600 });
    return newKey;
  } catch {
    return crypto.randomBytes(32);
  }
}

const CREDENTIAL_ENCRYPTION_KEY: Buffer = loadOrGenerateEncryptionKey();

interface EncryptedCredentialsEnvelope {
  app: 'qamar_sat_encrypted_credentials';
  algorithm: 'aes-256-gcm';
  version: number;
  updatedAt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

function encryptProtectedBundle(
  bundle: QamarSatProtectedCredentialsBundle
): EncryptedCredentialsEnvelope {
  const serialized = serializeVerifiedJson(bundle, false);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', CREDENTIAL_ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([
    cipher.update(serialized.jsonString, 'utf-8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    app: 'qamar_sat_encrypted_credentials',
    algorithm: 'aes-256-gcm',
    version: bundle.version,
    updatedAt: bundle.updatedAt,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

function decryptProtectedBundle(
  envelope: EncryptedCredentialsEnvelope
): QamarSatProtectedCredentialsBundle {
  if (
    !envelope ||
    envelope.algorithm !== 'aes-256-gcm' ||
    !envelope.iv ||
    !envelope.tag ||
    !envelope.ciphertext
  ) {
    throw new Error('صيغة حزمة بيانات الدخول المشفرة غير صالحة.');
  }
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    CREDENTIAL_ENCRYPTION_KEY,
    Buffer.from(envelope.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf-8')) as QamarSatProtectedCredentialsBundle;
}

function loadFirebaseProjectId(): string | null {
  try {
    const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return null;
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {
      projectId?: string;
    };
    if (!raw.projectId || raw.projectId === 'remixed-project-id') return null;
    return raw.projectId;
  } catch {
    return null;
  }
}

const projectId = loadFirebaseProjectId();
if (projectId) {
  const app = getApps().length ? getApp() : initializeApp({ projectId });
  // Ensure auth module initializes cleanly for token verification
  getAuth(app);
}

function createEmptyManifest(): QamarSatManifest {
  return {
    app: 'qamar_sat',
    schemaVersion: 3,
    version: 0,
    updatedAt: new Date(0).toISOString(),
    credentialsSeparated: true,
    protectedCredentialsEndpoint: '/api/qamar-sat/protected-credentials',
    summary: {
      activeServersCount: 0,
      activeChannelsCount: 0,
      activeStreamsCount: 0,
      vodCount: 0,
      seriesCount: 0,
      deletedServersCount: 0,
      deletedItemsCount: 0,
      approvedSubscriptionsCount: 0,
      approvedDevicesCount: 0,
    },
    authSummary: {
      subscriptions: [],
      devices: [],
    },
    servers: [],
    channels: [],
    vodItems: [],
    seriesItems: [],
    deletedServerIds: [],
    deletedItemIds: [],
    tombstones: [],
  };
}

function readPublishedManifest(): QamarSatManifest {
  try {
    if (fs.existsSync(PUBLISHED_MANIFEST_PATH)) {
      const raw = fs.readFileSync(PUBLISHED_MANIFEST_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && parsed.app === 'qamar_sat') {
        const res = migrateLegacyPublicManifest(parsed);
        if (res.migrated) {
          if (res.extractedCredentials && !fs.existsSync(PROTECTED_CREDS_PATH)) {
            saveProtectedCredentialsEnvelope(res.extractedCredentials);
          }
          savePublishedManifest(res.publicManifest);
        }
        return res.publicManifest;
      }
    }
  } catch {
    // Fallback to empty structure below
  }
  return createEmptyManifest();
}

function savePublishedManifest(manifest: QamarSatManifest): number {
  if (!fs.existsSync(PUBLISHED_DATA_DIR)) {
    fs.mkdirSync(PUBLISHED_DATA_DIR, { recursive: true });
  }
  const verified = serializeVerifiedJson(manifest, false);
  fs.writeFileSync(PUBLISHED_MANIFEST_PATH, verified.jsonString, 'utf-8');
  return verified.byteLength;
}

function saveProtectedCredentialsEnvelope(
  bundle: QamarSatProtectedCredentialsBundle
): void {
  if (!fs.existsSync(PUBLISHED_DATA_DIR)) {
    fs.mkdirSync(PUBLISHED_DATA_DIR, { recursive: true });
  }
  const envelope = encryptProtectedBundle(bundle);
  const verified = serializeVerifiedJson(envelope, false);
  fs.writeFileSync(PROTECTED_CREDS_PATH, verified.jsonString, 'utf-8');
}

function readProtectedEnvelope(): EncryptedCredentialsEnvelope | null {
  try {
    if (!fs.existsSync(PROTECTED_CREDS_PATH)) return null;
    const raw = fs.readFileSync(PROTECTED_CREDS_PATH, 'utf-8');
    return JSON.parse(raw) as EncryptedCredentialsEnvelope;
  } catch {
    return null;
  }
}

function isPrivateOrBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd')
    );
  }
  return true;
}

async function validateExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('صيغة الرابط غير صالحة.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('يُسمح فقط ببروتوكول HTTP أو HTTPS.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('عنوان المضيف غير مسموح به لأسباب أمنية.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      throw new Error('العناوين الداخلية أو الخاصة غير مسموح بها.');
    }
  } else {
    try {
      const lookup = await dns.lookup(host, { all: true });
      for (const addr of lookup) {
        if (isPrivateOrBlockedIp(addr.address)) {
          throw new Error('المضيف يشير إلى عنوان شبكة داخلية محظورة.');
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('محظورة')) {
        throw err;
      }
      throw new Error('تعذر حل اسم النطاق (DNS) للسيرفر.');
    }
  }

  return parsed;
}

async function fetchTextWithCap(url: string, maxBytes = 15 * 1024 * 1024): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': 'VLC/3.0.20 LibVLC/3.0.20',
        Accept: '*/*',
      },
    });
    if (!res.ok) {
      throw new Error(`استجاب السيرفر برمز HTTP ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      throw new Error('حجم القائمة يتجاوز الحد الأقصى المسموح به (15MB).');
    }
    return new TextDecoder('utf-8').decode(buf);
  } finally {
    clearTimeout(timer);
  }
}

async function verifyBearerUser(req: express.Request, res: express.Response): Promise<boolean> {
  if (!projectId) {
    res.status(503).json({
      error: 'لم يتم تهيئة مشروع Firebase بعد للتحقق من الجلسة.',
    });
    return false;
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'مطلوب رمز مصادقة صالح.' });
    return false;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  try {
    const decoded = await getAuth().verifyIdToken(token);
    if (!decoded.email_verified || !decoded.email) {
      res.status(403).json({ error: 'البريد الإلكتروني غير موثق.' });
      return false;
    }
    return true;
  } catch {
    res.status(401).json({ error: 'انتهت صلاحية الجلسة أو الرمز غير صالح.' });
    return false;
  }
}

function sendVerifiedPublicJson(res: express.Response, payload: unknown): void {
  const verified = serializeVerifiedJson(payload, false);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.send(verified.jsonString);
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      firebaseConfigured: Boolean(projectId),
      persistentEncryptionKey: Boolean((process.env.QAMAR_CONFIG_SECRET || '').trim() || fs.existsSync(KEY_FILE_PATH)),
    });
  });

  // Public Qamar Sat App JSON Manifest Endpoints (credential-free, CORS enabled)
  const publicPaths = [
    '/api/qamar-sat.json',
    '/qamar-sat.json',
    '/api/qamar-sat/core.json',
    '/api/qamar-sat/streams.json',
    '/api/qamar-sat/library.json',
  ];
  for (const p of publicPaths) {
    app.options(p, (_req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.status(204).end();
    });
  }

  app.get('/api/qamar-sat.json', (_req, res) => {
    sendVerifiedPublicJson(res, readPublishedManifest());
  });
  app.get('/qamar-sat.json', (_req, res) => {
    sendVerifiedPublicJson(res, readPublishedManifest());
  });
  app.get('/api/qamar-sat/core.json', (_req, res) => {
    const split = buildSplitQamarSatExports(readPublishedManifest());
    sendVerifiedPublicJson(res, split.core);
  });
  app.get('/api/qamar-sat/streams.json', (_req, res) => {
    const split = buildSplitQamarSatExports(readPublishedManifest());
    sendVerifiedPublicJson(res, split.channelsAndStreams);
  });
  app.get('/api/qamar-sat/library.json', (_req, res) => {
    const split = buildSplitQamarSatExports(readPublishedManifest());
    sendVerifiedPublicJson(res, split.library);
  });

  // Protected & Encrypted Server Credentials Endpoints (strictly Bearer-authenticated, NO wildcard CORS)
  app.get('/api/qamar-sat/protected-credentials', async (req, res) => {
    if (!(await verifyBearerUser(req, res))) return;
    const envelope = readProtectedEnvelope();
    if (!envelope) {
      return res.status(404).json({
        error: 'لا توجد حزمة بيانات دخول محمية منشورة بعد.',
      });
    }
    try {
      const decrypted = decryptProtectedBundle(envelope);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.json(decrypted);
    } catch (err) {
      return res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'تعذر فك تشفير حزمة بيانات الدخول المحمية.',
      });
    }
  });

  app.get('/api/qamar-sat/encrypted-bundle', async (req, res) => {
    if (!(await verifyBearerUser(req, res))) return;
    const envelope = readProtectedEnvelope();
    if (!envelope) {
      return res.status(404).json({
        error: 'لا توجد حزمة بيانات مشفرة منشورة بعد.',
      });
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.json(envelope);
  });

  // Admin-authenticated endpoint to publish public JSON + encrypted protected credentials
  app.post('/api/qamar-sat/publish', async (req, res) => {
    if (!(await verifyBearerUser(req, res))) return;
    const body = req.body as
      | {
          publicManifest?: QamarSatManifest;
          protectedCredentials?: QamarSatProtectedCredentialsBundle;
        }
      | QamarSatManifest
      | undefined;

    const publicManifest =
      body && 'publicManifest' in body && body.publicManifest
        ? body.publicManifest
        : (body as QamarSatManifest | undefined);

    const protectedCredentials =
      body && 'protectedCredentials' in body ? body.protectedCredentials : undefined;

    if (
      !publicManifest ||
      publicManifest.app !== 'qamar_sat' ||
      !Array.isArray(publicManifest.servers)
    ) {
      return res.status(400).json({ error: 'صيغة ملف التكامل غير صالحة للنشر.' });
    }

    const validation = validateQamarSatManifest(publicManifest);
    if (!validation.valid) {
      return res.status(400).json({
        error: validation.errors[0] || 'فشل التحقق من صحة الملف العام قبل النشر.',
        validation,
      });
    }

    if (
      protectedCredentials &&
      (protectedCredentials.app !== 'qamar_sat_protected' ||
        !Array.isArray(protectedCredentials.servers))
    ) {
      return res.status(400).json({
        error: 'صيغة حزمة بيانات الدخول المحمية غير صالحة.',
      });
    }

    try {
      const byteLength = savePublishedManifest(publicManifest);
      if (protectedCredentials) {
        saveProtectedCredentialsEnvelope(protectedCredentials);
      }
      return res.json({
        ok: true,
        version: publicManifest.version,
        updatedAt: publicManifest.updatedAt,
        byteLength,
        endpointPath: '/api/qamar-sat.json',
        splitEndpoints: {
          core: '/api/qamar-sat/core.json',
          streams: '/api/qamar-sat/streams.json',
          library: '/api/qamar-sat/library.json',
        },
        protectedCredentialsEndpoint: '/api/qamar-sat/protected-credentials',
        credentialsEncrypted: Boolean(protectedCredentials),
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'تعذر حفظ ملف التكامل على الخادم.',
      });
    }
  });

  app.post('/api/sync-proxy', async (req, res) => {
    if (!(await verifyBearerUser(req, res))) return;

    const body = req.body as {
      type?: 'm3u' | 'xtream';
      baseUrl?: string;
      m3uUrl?: string;
      username?: string;
      password?: string;
    };

    const type = body?.type;
    const baseUrl = String(body?.baseUrl ?? '').trim();
    const m3uUrl = String(body?.m3uUrl ?? '').trim();
    const username = String(body?.username ?? '').trim();
    const password = String(body?.password ?? '').trim();

    if (type !== 'm3u' && type !== 'xtream') {
      return res.status(400).json({ error: 'نوع السيرفر غير مدعوم.' });
    }

    try {
      if (type === 'm3u') {
        const cleanBase = baseUrl.replace(/\/+$/, '');
        const targetUrl =
          m3uUrl ||
          `${cleanBase}/get.php?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}&type=m3u_plus&output=ts`;

        const validated = await validateExternalUrl(targetUrl);
        const rawText = await fetchTextWithCap(validated.toString());
        const check = inspectUpstreamResponseText(rawText);
        if (!check.ok) {
          throw new Error(
            check.message || 'أعاد السيرفر استجابة HTML أو غير صالحة.'
          );
        }
        const items = parseM3UPlaylist(rawText);

        return res.json({
          ok: true,
          count: items.length,
          vodCount: 0,
          seriesCount: 0,
          items: items.slice(0, 1500),
          vodItems: [],
          seriesItems: [],
          truncated: items.length > 1500,
        });
      }

      // Xtream API (Live + VOD + Series + Categories)
      const validatedBase = await validateExternalUrl(baseUrl);
      const originBase = validatedBase.toString().replace(/\/+$/, '');
      const u = encodeURIComponent(username);
      const p = encodeURIComponent(password);

      const liveStreamsApiUrl = `${originBase}/player_api.php?username=${u}&password=${p}&action=get_live_streams`;
      const liveCatsApiUrl = `${originBase}/player_api.php?username=${u}&password=${p}&action=get_live_categories`;
      const vodStreamsApiUrl = `${originBase}/player_api.php?username=${u}&password=${p}&action=get_vod_streams`;
      const vodCatsApiUrl = `${originBase}/player_api.php?username=${u}&password=${p}&action=get_vod_categories`;
      const seriesApiUrl = `${originBase}/player_api.php?username=${u}&password=${p}&action=get_series`;
      const seriesCatsApiUrl = `${originBase}/player_api.php?username=${u}&password=${p}&action=get_series_categories`;

      const [
        streamsText,
        liveCatsText,
        vodText,
        vodCatsText,
        seriesText,
        seriesCatsText,
      ] = await Promise.all([
        fetchTextWithCap(liveStreamsApiUrl),
        fetchTextWithCap(liveCatsApiUrl).catch(() => '[]'),
        fetchTextWithCap(vodStreamsApiUrl).catch(() => '[]'),
        fetchTextWithCap(vodCatsApiUrl).catch(() => '[]'),
        fetchTextWithCap(seriesApiUrl).catch(() => '[]'),
        fetchTextWithCap(seriesCatsApiUrl).catch(() => '[]'),
      ]);

      const streamInspection = inspectUpstreamResponseText(streamsText);
      if (!streamInspection.ok) {
        throw new Error(
          streamInspection.message ||
            'استجاب السيرفر ببيانات غير صالحة (HTML/فارغة) عند طلب القنوات المباشرة.'
        );
      }

      const liveCategoryMap = parseXtreamCategories(liveCatsText);
      const vodCategoryMap = parseXtreamCategories(vodCatsText);
      const seriesCategoryMap = parseXtreamCategories(seriesCatsText);

      const parsedStreams = JSON.parse(streamsText.replace(/^\uFEFF/, '').trim()) as unknown;
      const items = parseXtreamJson(
        parsedStreams,
        originBase,
        username,
        password,
        liveCategoryMap
      );

      let vodItems: ReturnType<typeof parseXtreamVodJson> = [];
      const vodInspection = inspectUpstreamResponseText(vodText);
      if (vodInspection.ok && vodInspection.kind === 'json') {
        try {
          const parsedVod = JSON.parse(vodText.replace(/^\uFEFF/, '').trim()) as unknown;
          vodItems = parseXtreamVodJson(
            parsedVod,
            originBase,
            username,
            password,
            vodCategoryMap
          );
        } catch {
          vodItems = [];
        }
      }

      let seriesItems: ReturnType<typeof parseXtreamSeriesJson> = [];
      const seriesInspection = inspectUpstreamResponseText(seriesText);
      if (seriesInspection.ok && seriesInspection.kind === 'json') {
        try {
          const parsedSeries = JSON.parse(
            seriesText.replace(/^\uFEFF/, '').trim()
          ) as unknown;
          seriesItems = parseXtreamSeriesJson(
            parsedSeries,
            originBase,
            username,
            password,
            seriesCategoryMap
          );
        } catch {
          seriesItems = [];
        }
      }

      return res.json({
        ok: true,
        count: items.length,
        vodCount: vodItems.length,
        seriesCount: seriesItems.length,
        items: items.slice(0, 1500),
        vodItems: vodItems.slice(0, 1000),
        seriesItems: seriesItems.slice(0, 1000),
        truncated:
          items.length > 1500 ||
          vodItems.length > 1000 ||
          seriesItems.length > 1000,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'فشل الاتصال بالسيرفر المصدر. استخدم الاستيراد اليدوي أو افتح رابط API في نافذة جديدة.';
      return res.status(502).json({
        error: message,
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Admin control server listening on port ${port}`);
  });
}

startServer();
