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
  parseXtreamVodJson,
} from './src/domain/playlistParser';
import { normalizeUpstreamUrl } from './src/domain/serverImportParser';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, firebaseConfigured: Boolean(projectId) });
  });

  app.post('/api/sync-proxy', async (req, res) => {
    if (!projectId) {
      return res.status(503).json({
        error: 'لم يتم تهيئة مشروع Firebase بعد للتحقق من الجلسة.',
      });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'مطلوب رمز مصادقة صالح.' });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    try {
      const decoded = await getAuth().verifyIdToken(token);
      if (!decoded.email_verified || !decoded.email) {
        return res.status(403).json({ error: 'البريد الإلكتروني غير موثق.' });
      }
    } catch {
      return res.status(401).json({ error: 'انتهت صلاحية الجلسة أو الرمز غير صالح.' });
    }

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
          `${cleanBase}/get.php?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}&type=m3u_plus`;

        const validated = await validateExternalUrl(targetUrl);
        const rawText = await fetchTextWithCap(validated.toString());
        const items = parseM3UPlaylist(rawText);

        return res.json({
          ok: true,
          count: items.length,
          items: items.slice(0, 600),
          truncated: items.length > 600,
        });
      }

      // Xtream API
      const validatedBase = await validateExternalUrl(baseUrl);
      const originBase = validatedBase.toString().replace(/\/+$/, '');
      const streamsApiUrl = `${originBase}/player_api.php?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}&action=get_live_streams`;
      const catsApiUrl = `${originBase}/player_api.php?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}&action=get_live_categories`;

      const [streamsText, catsText] = await Promise.all([
        fetchTextWithCap(streamsApiUrl),
        fetchTextWithCap(catsApiUrl).catch(() => '[]'),
      ]);

      const categoryMap: Record<string, string> = {};
      try {
        const parsedCats = JSON.parse(catsText) as Array<{
          category_id?: string | number;
          category_name?: string;
        }>;
        if (Array.isArray(parsedCats)) {
          for (const cat of parsedCats) {
            if (cat.category_id !== undefined && cat.category_name) {
              categoryMap[String(cat.category_id)] = cat.category_name;
            }
          }
        }
      } catch {
        // Optional categories lookup fallback
      }

      const parsedStreams = JSON.parse(streamsText) as unknown;
      const items = parseXtreamJson(
        parsedStreams,
        originBase,
        username,
        password,
        categoryMap
      );

      return res.json({
        ok: true,
        count: items.length,
        items: items.slice(0, 600),
        truncated: items.length > 600,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'فشل الاتصال بالسيرفر المصدر. استخدم الاستيراد اليدوي كمسار بديل.';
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
