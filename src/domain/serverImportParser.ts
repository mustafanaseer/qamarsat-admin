import { MAX_LEN } from './constants';
import type { ServerType } from './types';

export interface ParsedServerInput {
  id: string;
  name: string;
  baseUrl: string;
  m3uUrl?: string;
  username: string;
  password: string;
  type: ServerType;
  priority: number;
}

function makeServerId(seed: string, idx: number): string {
  const clean = seed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  let hash = 0x811c9dc5;
  const full = `${seed}|${idx}`;
  for (let i = 0; i < full.length; i++) {
    hash ^= full.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `srv_${clean || 'src'}_${hex}`.slice(0, MAX_LEN.id);
}

/**
 * Normalizes URLs like https://host:80/... to http://host:80/... to prevent TLS errors on port 80,
 * and adds http:// if the user supplied bare host:port.
 */
export function normalizeUpstreamUrl(rawUrl: string): string {
  let trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed) && /^[a-zA-Z0-9.-]+\.[a-zA-Z0-9]{2,}(?::\d{1,5})?(?:\/.*)?$/.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && parsed.port === '80') {
      parsed.protocol = 'http:';
    }
    if (parsed.pathname === '/' && !parsed.search) {
      return parsed.toString().replace(/\/+$/, '');
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

function extractCleanOrigin(rawUrl: string): string {
  const normalized = normalizeUpstreamUrl(rawUrl);
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

function isLikelyHostOrUrl(value: string): boolean {
  const v = value.trim();
  if (!v || /\s/.test(v)) return false;
  if (/^https?:\/\/.+/i.test(v)) return true;
  return /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?::\d{1,5})?(?:\/\S*)?$/.test(v);
}

/**
 * Extracts server credentials from a single M3U Plus or Xtream API URL.
 */
export function parseServerFromUrl(
  rawUrl: string,
  options?: { name?: string; priority?: number; index?: number }
): ParsedServerInput | null {
  let parsed: URL;
  try {
    parsed = new URL(normalizeUpstreamUrl(rawUrl));
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const username = parsed.searchParams.get('username')?.trim() || '';
  const password = parsed.searchParams.get('password')?.trim() || '';

  // Also support /live/user/pass/... style URLs
  let pathUser = username;
  let pathPass = password;
  const pathParts = parsed.pathname.split('/').filter(Boolean);
  if ((!pathUser || !pathPass) && pathParts.length >= 3) {
    if (pathParts[0] === 'live' || pathParts[0] === 'movie' || pathParts[0] === 'series') {
      pathUser = pathUser || pathParts[1] || '';
      pathPass = pathPass || pathParts[2] || '';
    }
  }

  const originWithPort = `${parsed.protocol}//${parsed.host}`;
  const isXtreamApi = parsed.pathname.toLowerCase().includes('player_api.php');
  const isM3uGet =
    parsed.pathname.toLowerCase().includes('get.php') ||
    parsed.searchParams.has('type');

  const type: ServerType = isM3uGet && !isXtreamApi ? 'm3u' : 'xtream';
  const finalUser = pathUser || 'user';
  const finalPass = pathPass || 'pass';
  const m3uUrl =
    isM3uGet || parsed.search.length > 0 ? parsed.toString() : undefined;

  const idx = options?.index ?? 0;
  const fallbackName =
    finalUser && finalUser !== 'user'
      ? `${parsed.hostname} (${finalUser})`
      : parsed.hostname || `سيرفر ${idx + 1}`;
  const name = (options?.name?.trim() || fallbackName).slice(0, MAX_LEN.name);

  return {
    id: makeServerId(`${parsed.hostname}_${finalUser}`, idx),
    name,
    baseUrl: originWithPort.slice(0, MAX_LEN.url),
    m3uUrl: m3uUrl?.slice(0, MAX_LEN.url),
    username: finalUser.slice(0, MAX_LEN.username),
    password: finalPass.slice(0, MAX_LEN.password),
    type,
    priority: options?.priority ?? idx + 1,
  };
}

interface PendingMultiLineServer {
  name?: string;
  baseUrl?: string;
  m3uUrl?: string;
  username?: string;
  password?: string;
  type?: ServerType;
  lineIndex: number;
}

/**
 * Parses one or more servers from:
 * 1. JSON array or { servers: [...] }
 * 2. Pipe/CSV/Tab delimited:
 *    - "http://host:port | username | password | اسم السيرفر (اختياري)"
 *    - "اسم السيرفر | http://host:port | username | password | xtream/m3u | priority"
 *    - "سيرفر 1: http://... | Username: x | Password: y | رابط M3U Plus: ..."
 * 3. Full M3U / Xtream URLs:
 *    - "http://host:port/get.php?username=USER&password=PASS&type=m3u_plus"
 * 4. Consecutive lines (صيغة الأسطر المتتالية):
 *    - Line 1: http://host:port (or Host: http://host:port)
 *    - Line 2: username=USER (or Username: USER)
 *    - Line 3: password=PASS (or Password: PASS)
 *    - Optional Line: name=Server Name
 */
export function parseServersFromText(
  content: string,
  startingPriority = 1
): ParsedServerInput[] {
  const trimmed = content.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return [];

  // 1. Try JSON array or object
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === 'object' &&
            Array.isArray((parsed as { servers?: unknown[] }).servers)
          ? (parsed as { servers: unknown[] }).servers
          : [parsed];

      const results: ParsedServerInput[] = [];
      list.forEach((item, idx) => {
        if (!item || typeof item !== 'object') return;
        const obj = item as Record<string, unknown>;
        const rawM3u = String(obj.m3uUrl || obj.m3u || obj.url || '').trim();
        const rawBase = String(obj.baseUrl || obj.host || obj.server || '').trim();
        const user = String(obj.username || obj.user || '').trim();
        const pass = String(obj.password || obj.pass || '').trim();
        const name = String(obj.name || obj.title || '').trim();
        const typeRaw = String(obj.type || '').toLowerCase();
        const priority = Number(obj.priority ?? startingPriority + results.length);

        if (rawM3u && (!rawBase || !user)) {
          const fromUrl = parseServerFromUrl(rawM3u, {
            name: name || undefined,
            priority,
            index: idx,
          });
          if (fromUrl) {
            results.push(fromUrl);
            return;
          }
        }

        if (rawBase) {
          const cleanBase = extractCleanOrigin(rawBase) || normalizeUpstreamUrl(rawBase).replace(/\/+$/, '');
          const inferredType: ServerType =
            typeRaw === 'm3u' || (rawM3u && typeRaw !== 'xtream')
              ? 'm3u'
              : 'xtream';
          results.push({
            id: makeServerId(`${cleanBase}_${user}`, idx),
            name: (name || `سيرفر ${results.length + 1}`).slice(0, MAX_LEN.name),
            baseUrl: cleanBase.slice(0, MAX_LEN.url),
            m3uUrl: rawM3u ? normalizeUpstreamUrl(rawM3u).slice(0, MAX_LEN.url) : undefined,
            username: (user || 'user').slice(0, MAX_LEN.username),
            password: (pass || 'pass').slice(0, MAX_LEN.password),
            type: inferredType,
            priority: Math.max(1, priority),
          });
        }
      });

      if (results.length > 0) return results;
    } catch {
      // Fall through to text line parsers
    }
  }

  const rawLines = trimmed.split(/\r?\n/);
  const results: ParsedServerInput[] = [];
  let pending: PendingMultiLineServer | null = null;

  const flushPending = () => {
    if (!pending) return;
    if (pending.baseUrl && pending.username && pending.password) {
      const cleanBase =
        extractCleanOrigin(pending.baseUrl) ||
        normalizeUpstreamUrl(pending.baseUrl).replace(/\/+$/, '');
      if (cleanBase) {
        let hostname = '';
        try {
          hostname = new URL(cleanBase).hostname;
        } catch {
          hostname = '';
        }
        const defaultName = hostname
          ? `سيرفر ${results.length + 1} (${hostname})`
          : `سيرفر ${results.length + 1}`;
        results.push({
          id: makeServerId(`${cleanBase}_${pending.username}`, pending.lineIndex),
          name: (pending.name?.trim() || defaultName).slice(0, MAX_LEN.name),
          baseUrl: cleanBase.slice(0, MAX_LEN.url),
          m3uUrl: pending.m3uUrl?.slice(0, MAX_LEN.url),
          username: pending.username.slice(0, MAX_LEN.username),
          password: pending.password.slice(0, MAX_LEN.password),
          type: pending.type || 'xtream',
          priority: startingPriority + results.length,
        });
      }
    }
    pending = null;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i].trim();
    if (!line) {
      // Blank line terminates any completed multi-line block
      flushPending();
      continue;
    }
    if (line.startsWith('#')) continue;

    // Pattern A: Key-value on a single line e.g. "سيرفر 1: http://... | Username: x | Password: y | رابط M3U Plus: https://..."
    if (
      /(?:^|[\s|,;])(?:username|user)\s*[:=]\s*([^\s|,;&]+)/i.test(line) &&
      /(?:^|[\s|,;])(?:password|pass|pwd)\s*[:=]\s*([^\s|,;&]+)/i.test(line)
    ) {
      flushPending();
      const userMatch = line.match(/(?:^|[\s|,;])(?:username|user)\s*[:=]\s*([^\s|,;&]+)/i);
      const passMatch = line.match(/(?:^|[\s|,;])(?:password|pass|pwd)\s*[:=]\s*([^\s|,;&]+)/i);
      const urls = line.match(/https?:\/\/[^\s|,;]+/gi) || [];
      const m3uCandidate = urls.find((u) => /get\.php|m3u/i.test(u));
      const baseCandidate =
        urls.find((u) => !/get\.php|m3u/i.test(u)) || urls[0] || '';
      const namePrefix = line
        .split(/https?:\/\//i)[0]
        .replace(/^(?:host|server|url|المضيف|السيرفر)\s*[:=]\s*/i, '')
        .replace(/[:|\-–]+$/, '')
        .trim();

      if (baseCandidate && userMatch && passMatch) {
        const cleanBase =
          extractCleanOrigin(baseCandidate) ||
          normalizeUpstreamUrl(baseCandidate).replace(/\/+$/, '');
        const cleanM3u = m3uCandidate
          ? normalizeUpstreamUrl(m3uCandidate)
          : undefined;
        const isExplicitM3u = Boolean(cleanM3u) && !/xtream/i.test(line);
        results.push({
          id: makeServerId(`${cleanBase}_${userMatch[1]}`, i),
          name: (namePrefix || `سيرفر ${results.length + 1}`).slice(0, MAX_LEN.name),
          baseUrl: cleanBase.slice(0, MAX_LEN.url),
          m3uUrl: cleanM3u?.slice(0, MAX_LEN.url),
          username: userMatch[1].slice(0, MAX_LEN.username),
          password: passMatch[1].slice(0, MAX_LEN.password),
          type: isExplicitM3u ? 'm3u' : 'xtream',
          priority: startingPriority + results.length,
        });
        continue;
      }
    }

    // Pattern B: Delimited format:
    //   "http://host:port | username | password | optional server name"
    //   or "name | http://host:port | username | password | optional type | optional priority"
    const sep = line.includes('|')
      ? '|'
      : line.includes('\t')
        ? '\t'
        : line.includes(',')
          ? ','
          : null;
    if (sep) {
      const parts = line.split(sep).map((p) => p.trim());
      if (parts.length >= 4 && isLikelyHostOrUrl(parts[1])) {
        flushPending();
        const [rawName, rawUrl, user, pass, rawType, rawPrio] = parts;
        const type: ServerType =
          rawType?.toLowerCase() === 'm3u' ? 'm3u' : 'xtream';
        const cleanBase =
          extractCleanOrigin(rawUrl) ||
          normalizeUpstreamUrl(rawUrl).replace(/\/+$/, '');
        results.push({
          id: makeServerId(`${cleanBase}_${user}`, i),
          name: (rawName || `سيرفر ${results.length + 1}`).slice(0, MAX_LEN.name),
          baseUrl: cleanBase.slice(0, MAX_LEN.url),
          username: user.slice(0, MAX_LEN.username),
          password: pass.slice(0, MAX_LEN.password),
          type,
          priority:
            rawPrio && Number.isFinite(Number(rawPrio))
              ? Math.max(1, Number(rawPrio))
              : startingPriority + results.length,
        });
        continue;
      }
      if (parts.length >= 3 && isLikelyHostOrUrl(parts[0])) {
        flushPending();
        const [rawUrl, user, pass, fourth, fifth] = parts;
        const fourthLower = fourth?.toLowerCase() || '';
        const isFourthType = fourthLower === 'xtream' || fourthLower === 'm3u';
        const type: ServerType = isFourthType
          ? (fourthLower as ServerType)
          : 'xtream';
        const explicitName = isFourthType ? fifth : fourth;
        const cleanBase =
          extractCleanOrigin(rawUrl) ||
          normalizeUpstreamUrl(rawUrl).replace(/\/+$/, '');
        let hostname = '';
        try {
          hostname = new URL(cleanBase).hostname;
        } catch {
          hostname = '';
        }
        results.push({
          id: makeServerId(`${cleanBase}_${user}`, i),
          name: (
            explicitName?.trim() ||
            (hostname ? `سيرفر ${results.length + 1} (${hostname})` : `سيرفر ${results.length + 1}`)
          ).slice(0, MAX_LEN.name),
          baseUrl: cleanBase.slice(0, MAX_LEN.url),
          username: user.slice(0, MAX_LEN.username),
          password: pass.slice(0, MAX_LEN.password),
          type,
          priority: startingPriority + results.length,
        });
        continue;
      }
    }

    // Pattern C: Full URL containing credentials (get.php?username=... or player_api.php?username=...)
    const fullUrlMatch = line.match(/https?:\/\/[^\s]+/i);
    if (
      fullUrlMatch &&
      (/username=/i.test(fullUrlMatch[0]) ||
        /\/(?:live|movie|series)\/[^/]+\/[^/]+/i.test(fullUrlMatch[0]))
    ) {
      flushPending();
      const nameBeforeUrl = line
        .slice(0, line.indexOf(fullUrlMatch[0]))
        .replace(/^(?:name|server|الاسم|السيرفر)\s*[:=]\s*/i, '')
        .replace(/[:|\-–]+$/, '')
        .trim();
      const parsedFromUrl = parseServerFromUrl(fullUrlMatch[0], {
        name: nameBeforeUrl || undefined,
        priority: startingPriority + results.length,
        index: i,
      });
      if (parsedFromUrl) {
        results.push(parsedFromUrl);
        continue;
      }
    }

    // Pattern D: Consecutive multi-line format
    // Host / Base URL line
    const hostLabeled = line.match(
      /^(?:host|server\s*url|base\s*url|server|url|المضيف|رابط\s*السيرفر|السيرفر)\s*[:=]\s*(.+)$/i
    );
    const hostCandidate = hostLabeled ? hostLabeled[1].trim() : line;
    if (isLikelyHostOrUrl(hostCandidate)) {
      if (pending?.baseUrl && pending.username && pending.password) {
        flushPending();
      } else if (pending?.baseUrl && !pending.username && !pending.password) {
        // Incomplete previous host without credentials; replace cleanly
        pending = null;
      }
      if (!pending) {
        pending = { lineIndex: i };
      }
      pending.baseUrl = hostCandidate;
      pending.type = 'xtream';
      continue;
    }

    // Username line
    const userLineMatch = line.match(
      /^(?:username|user|login|اسم\s*المستخدم|المستخدم)\s*[:=]\s*(.+)$/i
    );
    if (userLineMatch) {
      if (!pending) pending = { lineIndex: i };
      pending.username = userLineMatch[1].trim();
      if (pending.baseUrl && pending.username && pending.password) {
        flushPending();
      }
      continue;
    }

    // Password line
    const passLineMatch = line.match(
      /^(?:password|pass|pwd|كلمة\s*المرور|المرور)\s*[:=]\s*(.+)$/i
    );
    if (passLineMatch) {
      if (!pending) pending = { lineIndex: i };
      pending.password = passLineMatch[1].trim();
      if (pending.baseUrl && pending.username && pending.password) {
        flushPending();
      }
      continue;
    }

    // Name / label line
    const nameLineMatch = line.match(
      /^(?:name|title|server\s*name|label|اسم\s*السيرفر|الاسم)\s*[:=]\s*(.+)$/i
    );
    if (nameLineMatch) {
      if (!pending) pending = { lineIndex: i };
      pending.name = nameLineMatch[1].trim();
      continue;
    }

    // Plain label line immediately before Host line
    if (!pending) {
      pending = { name: line.replace(/[:\-–]+$/, '').trim(), lineIndex: i };
    }
  }

  flushPending();
  return results;
}
