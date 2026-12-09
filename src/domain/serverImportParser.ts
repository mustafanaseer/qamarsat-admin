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
 * Normalizes URLs like https://host:80/... to http://host:80/... to prevent TLS errors on port 80.
 */
export function normalizeUpstreamUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && parsed.port === '80') {
      parsed.protocol = 'http:';
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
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

  const type: ServerType = isXtreamApi && !isM3uGet ? 'xtream' : 'm3u';
  const finalUser = pathUser || 'user';
  const finalPass = pathPass || 'pass';
  const m3uUrl =
    type === 'm3u' && (isM3uGet || parsed.search.length > 0)
      ? parsed.toString()
      : undefined;

  const idx = options?.index ?? 0;
  const name = (options?.name || parsed.hostname || `سيرفر ${idx + 1}`).slice(
    0,
    MAX_LEN.name
  );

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

/**
 * Parses one or more servers from JSON, CSV, pipe-delimited lines, M3U/Xtream URLs,
 * or human-readable key-value lines (e.g. "سيرفر 1: http://... | Username: ... | Password: ...").
 */
export function parseServersFromText(
  content: string,
  startingPriority = 1
): ParsedServerInput[] {
  const trimmed = content.trim();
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
          const cleanBase = normalizeUpstreamUrl(rawBase);
          const inferredType: ServerType =
            typeRaw === 'xtream' || (!rawM3u && typeRaw !== 'm3u')
              ? 'xtream'
              : 'm3u';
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

  // 2. Line-by-line parser (handles structured Arabic/English lines, CSV, pipe-separated, and raw URLs)
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const results: ParsedServerInput[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Pattern A: Key-value pipe format e.g. "سيرفر 1: http://... | Username: x | Password: y | رابط M3U Plus: https://..."
    if (
      /(?:^|[\s|,;])username\s*[:=]\s*([^\s|,;&]+)/i.test(line) &&
      /(?:^|[\s|,;])password\s*[:=]\s*([^\s|,;&]+)/i.test(line)
    ) {
      const userMatch = line.match(/(?:^|[\s|,;])username\s*[:=]\s*([^\s|,;&]+)/i);
      const passMatch = line.match(/(?:^|[\s|,;])password\s*[:=]\s*([^\s|,;&]+)/i);
      const urls = line.match(/https?:\/\/[^\s|,;]+/gi) || [];
      const m3uCandidate = urls.find(
        (u) => /get\.php|m3u/i.test(u)
      );
      const baseCandidate =
        urls.find((u) => !/get\.php|m3u/i.test(u)) || urls[0] || '';
      const namePrefix = line
        .split(/https?:\/\//i)[0]
        .replace(/[:|\-–]+$/, '')
        .trim();

      if (baseCandidate && userMatch && passMatch) {
        const cleanBase = normalizeUpstreamUrl(baseCandidate).replace(/\/+$/, '');
        const cleanM3u = m3uCandidate
          ? normalizeUpstreamUrl(m3uCandidate)
          : undefined;
        const isXtream = /xtream/i.test(line) && !cleanM3u;
        results.push({
          id: makeServerId(`${cleanBase}_${userMatch[1]}`, i),
          name: (namePrefix || `سيرفر ${results.length + 1}`).slice(0, MAX_LEN.name),
          baseUrl: cleanBase.slice(0, MAX_LEN.url),
          m3uUrl: cleanM3u?.slice(0, MAX_LEN.url),
          username: userMatch[1].slice(0, MAX_LEN.username),
          password: passMatch[1].slice(0, MAX_LEN.password),
          type: isXtream ? 'xtream' : 'm3u',
          priority: startingPriority + results.length,
        });
        continue;
      }
    }

    // Pattern B: Delimited format "name | url | username | password | type" or CSV "name,url,username,password"
    const sep = line.includes('|') ? '|' : line.includes('\t') ? '\t' : line.includes(',') ? ',' : null;
    if (sep) {
      const parts = line.split(sep).map((p) => p.trim());
      if (parts.length >= 4 && /^https?:\/\//i.test(parts[1])) {
        const [rawName, rawUrl, user, pass, rawType, rawPrio] = parts;
        const type: ServerType =
          rawType?.toLowerCase() === 'xtream' ? 'xtream' : 'm3u';
        const cleanBase = normalizeUpstreamUrl(rawUrl).replace(/\/+$/, '');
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
      if (parts.length >= 3 && /^https?:\/\//i.test(parts[0])) {
        const [rawUrl, user, pass, rawType] = parts;
        const cleanBase = normalizeUpstreamUrl(rawUrl).replace(/\/+$/, '');
        results.push({
          id: makeServerId(`${cleanBase}_${user}`, i),
          name: `سيرفر ${results.length + 1}`,
          baseUrl: cleanBase.slice(0, MAX_LEN.url),
          username: user.slice(0, MAX_LEN.username),
          password: pass.slice(0, MAX_LEN.password),
          type: rawType?.toLowerCase() === 'xtream' ? 'xtream' : 'm3u',
          priority: startingPriority + results.length,
        });
        continue;
      }
    }

    // Pattern C: Standalone URL (M3U get.php or Xtream player_api.php)
    const urlMatch = line.match(/https?:\/\/[^\s]+/i);
    if (urlMatch) {
      const parsedFromUrl = parseServerFromUrl(urlMatch[0], {
        priority: startingPriority + results.length,
        index: i,
      });
      if (parsedFromUrl) {
        results.push(parsedFromUrl);
      }
    }
  }

  return results;
}
