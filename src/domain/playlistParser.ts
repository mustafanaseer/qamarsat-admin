import {
  detectQuality,
  extractCleanChannelTitle,
  normalizeChannelName,
} from './channelNormalizer';
import type { ParsedPlaylistItem, StreamQuality } from './types';

function readExtInfAttribute(line: string, attr: string): string {
  const regex = new RegExp(`${attr}=(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = line.match(regex);
  return (match?.[1] ?? match?.[2] ?? '').trim();
}

function isValidStreamUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function parseM3UPlaylist(content: string): ParsedPlaylistItem[] {
  if (!content || typeof content !== 'string') return [];

  const lines = content.split(/\r?\n/);
  const results: ParsedPlaylistItem[] = [];

  let pendingMeta: {
    rawTitle: string;
    category: string;
    logoUrl: string;
  } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      const commaIdx = line.lastIndexOf(',');
      const titleFromSuffix =
        commaIdx !== -1 ? line.slice(commaIdx + 1).trim() : '';
      const tvgName = readExtInfAttribute(line, 'tvg-name');
      const rawTitle = titleFromSuffix || tvgName || 'قناة غير مسماة';
      const category =
        readExtInfAttribute(line, 'group-title') || 'عام';
      const logoUrl = readExtInfAttribute(line, 'tvg-logo');

      pendingMeta = {
        rawTitle,
        category,
        logoUrl,
      };
      continue;
    }

    if (line.startsWith('#EXTGRP:') && pendingMeta) {
      const grp = line.slice('#EXTGRP:'.length).trim();
      if (grp) pendingMeta.category = grp;
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    if (isValidStreamUrl(line)) {
      const rawTitle = pendingMeta?.rawTitle || 'قناة مباشرة';
      const normalizedKey = normalizeChannelName(rawTitle);
      if (!normalizedKey) {
        pendingMeta = null;
        continue;
      }

      results.push({
        rawTitle,
        normalizedKey,
        cleanName: extractCleanChannelTitle(rawTitle),
        category: pendingMeta?.category || 'عام',
        logoUrl: pendingMeta?.logoUrl || '',
        streamUrl: line,
        quality: detectQuality(rawTitle),
      });
      pendingMeta = null;
    }
  }

  return results;
}

interface RawXtreamItem {
  stream_id?: number | string;
  id?: number | string;
  name?: string;
  title?: string;
  stream_icon?: string;
  logo?: string;
  logoUrl?: string;
  category_name?: string;
  category?: string;
  group?: string;
  streamUrl?: string;
  url?: string;
  quality?: StreamQuality;
}

export function parseXtreamJson(
  payload: unknown,
  baseUrl: string,
  username: string,
  password: string,
  categoryMap?: Record<string, string>
): ParsedPlaylistItem[] {
  const items: RawXtreamItem[] = Array.isArray(payload)
    ? payload
    : payload &&
        typeof payload === 'object' &&
        Array.isArray((payload as { channels?: unknown[] }).channels)
      ? (payload as { channels: RawXtreamItem[] }).channels
      : [];

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const results: ParsedPlaylistItem[] = [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;

    const rawTitle = String(item.name || item.title || '').trim();
    if (!rawTitle) continue;

    let streamUrl = String(item.streamUrl || item.url || '').trim();
    if (!streamUrl && item.stream_id !== undefined && cleanBase && username && password) {
      streamUrl = `${cleanBase}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${encodeURIComponent(String(item.stream_id))}.m3u8`;
    }

    if (!isValidStreamUrl(streamUrl)) continue;

    const normalizedKey = normalizeChannelName(rawTitle);
    if (!normalizedKey) continue;

    const rawCategoryId = (item as { category_id?: string | number }).category_id;
    const mappedCategory =
      rawCategoryId !== undefined && categoryMap
        ? categoryMap[String(rawCategoryId)]
        : undefined;

    results.push({
      rawTitle,
      normalizedKey,
      cleanName: extractCleanChannelTitle(rawTitle),
      category: String(
        item.category_name || item.category || item.group || mappedCategory || 'عام'
      ).trim(),
      logoUrl: String(item.stream_icon || item.logo || item.logoUrl || '').trim(),
      streamUrl,
      quality: item.quality || detectQuality(rawTitle),
    });
  }

  return results;
}

/**
 * Universal channel parser: accepts M3U (#EXTINF), JSON, CSV/pipe lines
 * ("Channel Name | https://stream.m3u8 | Category | Quality"), or plain stream URLs.
 */
export function parseChannelsAuto(
  content: string,
  options?: {
    baseUrl?: string;
    username?: string;
    password?: string;
    defaultCategory?: string;
  }
): ParsedPlaylistItem[] {
  const trimmed = content.trim();
  if (!trimmed) return [];

  // 1. JSON array or { channels: [...] }
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const fromJson = parseXtreamJson(
        parsed,
        options?.baseUrl || '',
        options?.username || '',
        options?.password || ''
      );
      if (fromJson.length > 0) return fromJson;
    } catch {
      // Fall through to text formats
    }
  }

  // 2. Standard M3U format
  if (/#EXTINF:/i.test(trimmed) || /#EXTM3U/i.test(trimmed)) {
    const m3u = parseM3UPlaylist(trimmed);
    if (m3u.length > 0) return m3u;
  }

  // 3. Delimited lines (pipe/CSV/tab) or plain stream URLs
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const results: ParsedPlaylistItem[] = [];
  const defaultCat = options?.defaultCategory || 'عام';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const sep = line.includes('|')
      ? '|'
      : line.includes('\t')
        ? '\t'
        : line.includes(',')
          ? ','
          : null;

    if (sep) {
      const parts = line.split(sep).map((p) => p.trim());
      // Support "name | url | category | quality | logo" or "url | name | category"
      const urlIdx = parts.findIndex((p) => isValidStreamUrl(p));
      if (urlIdx !== -1) {
        const streamUrl = parts[urlIdx];
        const rawTitle =
          urlIdx === 0
            ? parts[1] || `قناة ${i + 1}`
            : parts[0] || `قناة ${i + 1}`;
        const category = parts[2] || defaultCat;
        const explicitQuality = parts[3]?.toUpperCase() as StreamQuality | undefined;
        const logoUrl = parts[4] && isValidStreamUrl(parts[4]) ? parts[4] : '';
        const normalizedKey = normalizeChannelName(rawTitle);
        if (normalizedKey) {
          const validQualities: StreamQuality[] = ['4K', 'FHD', 'HD', 'SD', 'UNKNOWN'];
          results.push({
            rawTitle,
            normalizedKey,
            cleanName: extractCleanChannelTitle(rawTitle),
            category,
            logoUrl,
            streamUrl,
            quality:
              explicitQuality && validQualities.includes(explicitQuality)
                ? explicitQuality
                : detectQuality(rawTitle),
          });
        }
        continue;
      }
    }

    // Standalone URL
    if (isValidStreamUrl(line)) {
      const urlObj = new URL(line);
      const lastSeg = urlObj.pathname.split('/').filter(Boolean).pop() || `قناة ${i + 1}`;
      const rawTitle = lastSeg.replace(/\.(m3u8|ts|mp4)$/i, '') || `قناة ${i + 1}`;
      const normalizedKey = normalizeChannelName(rawTitle) || `channel ${i + 1}`;
      results.push({
        rawTitle,
        normalizedKey,
        cleanName: extractCleanChannelTitle(rawTitle),
        category: defaultCat,
        logoUrl: '',
        streamUrl: line,
        quality: detectQuality(rawTitle),
      });
    }
  }

  return results;
}
