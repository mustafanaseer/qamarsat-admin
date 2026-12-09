import type { StreamQuality } from './types';

const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g;

const QUALITY_PATTERNS: Array<{ quality: StreamQuality; regex: RegExp }> = [
  { quality: '4K', regex: /\b(4k|uhd|2160p|8k)\b/i },
  { quality: 'FHD', regex: /\b(fhd|1080p|full\s*hd)\b/i },
  { quality: 'HD', regex: /\b(hd|720p)\b/i },
  { quality: 'SD', regex: /\b(sd|480p|360p|low)\b/i },
];

const STRIP_TOKENS_RE =
  /\b(4k|8k|uhd|fhd|full\s*hd|hd|sd|hevc|h\.?265|h\.?264|x265|x264|1080p|720p|2160p|480p|60fps|50fps|raw|vip|backup|bck|multi|audio|sub)\b/gi;

const PREFIX_TAG_RE =
  /^\s*(?:[\[\(\|【{]?\s*(?:ar|uk|us|usa|fr|de|tr|es|it|nl|be|pt|ru|ae|sa|eg|iq|kw|qa|lb|ma|tn|dz|jo|mena|int|live|tv|vip)\s*[\]\)\|】}]?\s*[:|\-–—\/\\]+\s*)+/i;

const BRACKET_QUALITY_OR_REGION_RE =
  /[\[\(\{【]([^\]\)\}】]{1,24})[\]\)\}】]/g;

const URL_QUALITY_PATTERNS: Array<{ quality: StreamQuality; regex: RegExp }> = [
  { quality: '4K', regex: /(?:^|[\/._-])(4k|uhd|2160p?|8k)(?:[\/._-]|$)/i },
  { quality: 'FHD', regex: /(?:^|[\/._-])(fhd|1080p?|fullhd)(?:[\/._-]|$)/i },
  { quality: 'HD', regex: /(?:^|[\/._-])(hd|720p?)(?:[\/._-]|$)/i },
  { quality: 'SD', regex: /(?:^|[\/._-])(sd|480p?|360p?)(?:[\/._-]|$)/i },
];

export function detectQuality(rawTitle: string, streamUrl?: string): StreamQuality {
  if (rawTitle) {
    for (const entry of QUALITY_PATTERNS) {
      if (entry.regex.test(rawTitle)) {
        return entry.quality;
      }
    }
  }
  if (streamUrl) {
    for (const entry of URL_QUALITY_PATTERNS) {
      if (entry.regex.test(streamUrl)) {
        return entry.quality;
      }
    }
  }
  return 'UNKNOWN';
}

export function normalizeLogoUrl(rawUrl: string | null | undefined): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (lower === 'null' || lower === 'none' || lower === 'n/a' || lower === 'undefined') {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

export function extractSafeHost(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

export function redactCredentialsInUrl(
  rawUrl: string,
  username?: string,
  password?: string
): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';

  try {
    const parsed = new URL(trimmed);
    parsed.username = '';
    parsed.password = '';

    for (const paramKey of ['username', 'user', 'password', 'pass', 'pwd', 'token', 'auth']) {
      if (parsed.searchParams.has(paramKey)) {
        parsed.searchParams.set(paramKey, 'PROTECTED');
      }
    }

    const segments = parsed.pathname.split('/');
    const hasXtreamMediaPrefix =
      segments.length >= 4 &&
      ['live', 'movie', 'series', 'timeshift'].includes((segments[1] || '').toLowerCase());

    if (hasXtreamMediaPrefix) {
      segments[2] = 'PROTECTED_USER';
      segments[3] = 'PROTECTED_PASS';
    }

    const cleanUser = (username || '').trim();
    const cleanPass = (password || '').trim();
    for (let i = 0; i < segments.length; i++) {
      const seg = decodeSafe(segments[i]);
      if (
        (cleanUser.length >= 2 && (seg === cleanUser || segments[i] === cleanUser)) ||
        (cleanPass.length >= 2 && (seg === cleanPass || segments[i] === cleanPass))
      ) {
        segments[i] = 'PROTECTED';
      }
    }

    parsed.pathname = segments.join('/');
    let result = parsed.toString();

    if (cleanUser.length >= 2) {
      result = result.split(encodeURIComponent(cleanUser)).join('PROTECTED');
      result = result.split(cleanUser).join('PROTECTED');
    }
    if (cleanPass.length >= 2) {
      result = result.split(encodeURIComponent(cleanPass)).join('PROTECTED');
      result = result.split(cleanPass).join('PROTECTED');
    }

    return result;
  } catch {
    return trimmed;
  }
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function normalizeArabicCharacters(input: string): string {
  return input
    .replace(ARABIC_DIACRITICS_RE, '')
    .replace(/\u0640/g, '') // tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي');
}

export function extractCleanChannelTitle(rawName: string): string {
  if (!rawName) return '';
  let text = rawName.trim();

  // Strip leading country/region prefixes like "AR: ", "|UK| ", "[SA] - "
  text = text.replace(PREFIX_TAG_RE, '');

  // Remove bracketed tokens that are region/quality/codec tags
  text = text.replace(BRACKET_QUALITY_OR_REGION_RE, (full, inner: string) => {
    const cleaned = inner.trim();
    if (
      /^(4k|8k|uhd|fhd|hd|sd|hevc|h265|h264|1080p|720p|vip|ar|uk|us|usa|fr|de|tr|sa|ae|eg|iq|mena|raw|backup)$/i.test(
        cleaned
      )
    ) {
      return ' ';
    }
    return ` ${cleaned} `;
  });

  // Remove quality/codec tokens anywhere in title
  text = text.replace(STRIP_TOKENS_RE, ' ');

  // Remove trailing/leading separators & decorative symbols
  text = text
    .replace(/[|•·★☆♦♣♠♥⚡🔥™®©]+/g, ' ')
    .replace(/[:\-–—_/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return text || rawName.trim();
}

export function normalizeChannelName(rawName: string): string {
  const cleanTitle = extractCleanChannelTitle(rawName);
  const arabicNormalized = normalizeArabicCharacters(cleanTitle);

  return arabicNormalized
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Produces a deterministic, Firestore-safe document ID (matching ^[a-zA-Z0-9_\-]+$)
 * from any normalized channel key (including Arabic titles).
 */
export function slugifyChannelKey(normalizedKey: string): string {
  const base = normalizedKey
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);

  // FNV-1a 32-bit hash for collision-free deterministic ID even for non-Latin names
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalizedKey.length; i++) {
    hash ^= normalizedKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hexHash = (hash >>> 0).toString(16).padStart(8, '0');

  return base ? `ch_${base}_${hexHash}` : `ch_${hexHash}`;
}
