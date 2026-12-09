import {
  detectQuality,
  extractCleanChannelTitle,
  normalizeChannelName,
  normalizeLogoUrl,
} from './channelNormalizer';
import type {
  ParsedPlaylistItem,
  ParsedSeriesItem,
  ParsedVodItem,
  StreamQuality,
  UpstreamInspectionResult,
} from './types';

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

/**
 * Rejects playlist generator / API endpoints (e.g. get.php, player_api.php)
 * so they are never erroneously saved as a playable TV channel.
 */
export function isPlaylistOrApiEndpointUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    const lowerPath = parsed.pathname.toLowerCase();
    if (
      lowerPath.endsWith('/get.php') ||
      lowerPath === '/get.php' ||
      lowerPath.endsWith('/player_api.php') ||
      lowerPath === '/player_api.php' ||
      lowerPath.endsWith('/panel_api.php') ||
      lowerPath === '/panel_api.php' ||
      lowerPath.endsWith('/xmltv.php') ||
      lowerPath === '/xmltv.php'
    ) {
      return true;
    }
    if (
      parsed.searchParams.has('username') &&
      parsed.searchParams.has('password') &&
      (parsed.searchParams.has('type') || parsed.searchParams.has('action'))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isBogusChannelTitle(title: string): boolean {
  const lower = title.trim().toLowerCase();
  if (!lower) return true;
  if (
    lower === 'get.php' ||
    lower === 'player_api.php' ||
    lower === 'panel_api.php' ||
    lower === 'xmltv.php' ||
    lower === 'unknown' ||
    lower === 'untitled' ||
    lower === 'قناة غير مسماة' ||
    lower === 'قناة مباشرة' ||
    /^قناة\s+\d+$/.test(lower)
  ) {
    return true;
  }
  return false;
}

/**
 * Safely inspects raw upstream text BEFORE JSON.parse so HTML error/Cloudflare pages
 * starting with "<" produce a clear diagnostic instead of SyntaxError.
 */
export function inspectUpstreamResponseText(raw: string): UpstreamInspectionResult {
  const clean = (raw || '').replace(/^\uFEFF/, '').trim();
  if (!clean) {
    return {
      ok: false,
      kind: 'empty',
      message: 'أعاد السيرفر استجابة فارغة (0 بايت).',
    };
  }

  if (
    clean.startsWith('<') ||
    /^(?:<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|<title[\s>]|<\?xml)/i.test(
      clean
    )
  ) {
    return {
      ok: false,
      kind: 'html',
      message:
        'أعاد السيرفر صفحة HTML أو حماية (تبدأ بالوسم <) بدلاً من بيانات JSON أو M3U. افتح رابط API في نافذة جديدة للتحقق أو نسخ الاستجابة مباشرة.',
    };
  }

  if (clean.startsWith('[') || clean.startsWith('{')) {
    return { ok: true, kind: 'json' };
  }

  if (/#EXTINF:/i.test(clean) || /#EXTM3U/i.test(clean)) {
    return { ok: true, kind: 'm3u' };
  }

  return { ok: true, kind: 'text' };
}

export function parseXtreamCategories(rawText: string): Record<string, string> {
  const check = inspectUpstreamResponseText(rawText);
  if (!check.ok || check.kind !== 'json') return {};
  try {
    const parsed = JSON.parse(rawText.replace(/^\uFEFF/, '').trim()) as unknown;
    const map: Record<string, string> = {};
    if (Array.isArray(parsed)) {
      for (const row of parsed) {
        if (!row || typeof row !== 'object') continue;
        const obj = row as { category_id?: string | number; category_name?: string };
        if (obj.category_id !== undefined && obj.category_name) {
          map[String(obj.category_id)] = String(obj.category_name).trim();
        }
      }
    }
    return map;
  } catch {
    return {};
  }
}

export function parseM3UPlaylist(content: string): ParsedPlaylistItem[] {
  const inspection = inspectUpstreamResponseText(content);
  if (!inspection.ok || inspection.kind === 'html') return [];

  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  const results: ParsedPlaylistItem[] = [];

  let pendingMeta: {
    rawTitle: string;
    category: string;
    logoUrl: string;
  } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^#EXTINF:/i.test(line)) {
      const commaIdx = line.lastIndexOf(',');
      const titleFromSuffix =
        commaIdx !== -1 ? line.slice(commaIdx + 1).trim() : '';
      const tvgName = readExtInfAttribute(line, 'tvg-name');
      const rawTitle = titleFromSuffix || tvgName;

      if (!rawTitle || isBogusChannelTitle(rawTitle)) {
        pendingMeta = null;
        continue;
      }

      const category = readExtInfAttribute(line, 'group-title') || 'عام';
      const logoUrl = readExtInfAttribute(line, 'tvg-logo');

      pendingMeta = {
        rawTitle,
        category,
        logoUrl,
      };
      continue;
    }

    if (/^#EXTGRP:/i.test(line) && pendingMeta) {
      const grp = line.slice('#EXTGRP:'.length).trim();
      if (grp) pendingMeta.category = grp;
      continue;
    }

    // Standard per-entry directives that precede the stream URL line
    if (line.startsWith('#')) {
      continue;
    }

    // Require an accompanying #EXTINF block and valid non-playlist stream URL
    if (pendingMeta && isValidStreamUrl(line) && !isPlaylistOrApiEndpointUrl(line)) {
      const normalizedKey = normalizeChannelName(pendingMeta.rawTitle);
      if (normalizedKey) {
        results.push({
          rawTitle: pendingMeta.rawTitle,
          normalizedKey,
          cleanName: extractCleanChannelTitle(pendingMeta.rawTitle),
          category: pendingMeta.category || 'عام',
          logoUrl: normalizeLogoUrl(pendingMeta.logoUrl),
          streamUrl: line,
          quality: detectQuality(pendingMeta.rawTitle, line),
        });
      }
      pendingMeta = null;
      continue;
    }

    // Any incomplete / non-URL line clears pending metadata so mismatched pairs cannot occur
    pendingMeta = null;
  }

  return results;
}

interface RawXtreamItem {
  stream_id?: number | string;
  series_id?: number | string;
  id?: number | string;
  name?: string;
  title?: string;
  stream_icon?: string;
  cover?: string;
  logo?: string;
  logoUrl?: string;
  category_id?: string | number;
  category_name?: string;
  category?: string;
  group?: string;
  streamUrl?: string;
  url?: string;
  quality?: StreamQuality;
  stream_type?: string;
  container_extension?: string;
  rating?: string | number;
  rating_5based?: string | number;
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
    // Skip VOD records if passed to live parser when explicit stream_type === 'movie'
    if (item.stream_type && String(item.stream_type).toLowerCase() === 'movie') {
      continue;
    }

    const rawTitle = String(item.name || item.title || '').trim();
    if (!rawTitle || isBogusChannelTitle(rawTitle)) continue;

    let streamUrl = String(item.streamUrl || item.url || '').trim();
    if (
      !streamUrl &&
      item.stream_id !== undefined &&
      item.stream_id !== null &&
      String(item.stream_id).trim() !== '' &&
      cleanBase &&
      username &&
      password
    ) {
      streamUrl = `${cleanBase}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${encodeURIComponent(String(item.stream_id))}.ts`;
    }

    if (!isValidStreamUrl(streamUrl) || isPlaylistOrApiEndpointUrl(streamUrl)) {
      continue;
    }

    const normalizedKey = normalizeChannelName(rawTitle);
    if (!normalizedKey) continue;

    const rawCategoryId = item.category_id;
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
      logoUrl: normalizeLogoUrl(String(item.stream_icon || item.logo || item.logoUrl || '')),
      streamUrl,
      quality:
        item.quality && item.quality !== 'UNKNOWN'
          ? item.quality
          : detectQuality(rawTitle, streamUrl),
    });
  }

  return results;
}

export function parseXtreamVodJson(
  payload: unknown,
  baseUrl: string,
  username: string,
  password: string,
  categoryMap?: Record<string, string>
): ParsedVodItem[] {
  const items: RawXtreamItem[] = Array.isArray(payload)
    ? payload
    : payload &&
        typeof payload === 'object' &&
        Array.isArray((payload as { vod_items?: unknown[] }).vod_items)
      ? (payload as { vod_items: RawXtreamItem[] }).vod_items
      : [];

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const results: ParsedVodItem[] = [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || item.title || '').trim();
    if (!name || isBogusChannelTitle(name)) continue;

    const extRaw = String(item.container_extension || 'mp4')
      .replace(/[^a-zA-Z0-9]/g, '')
      .toLowerCase();
    const containerExtension = extRaw || 'mp4';

    const sid = item.stream_id ?? item.id;
    let streamUrl = String(item.streamUrl || item.url || '').trim();
    if (
      !streamUrl &&
      sid !== undefined &&
      sid !== null &&
      String(sid).trim() !== '' &&
      cleanBase &&
      username &&
      password
    ) {
      streamUrl = `${cleanBase}/movie/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${encodeURIComponent(String(sid))}.${containerExtension}`;
    }

    if (!isValidStreamUrl(streamUrl) || isPlaylistOrApiEndpointUrl(streamUrl)) {
      continue;
    }

    const mappedCategory =
      item.category_id !== undefined && categoryMap
        ? categoryMap[String(item.category_id)]
        : undefined;

    results.push({
      name,
      category: String(
        item.category_name || item.category || item.group || mappedCategory || 'أفلام ومكتبة'
      ).trim(),
      logoUrl: normalizeLogoUrl(
        String(item.stream_icon || item.cover || item.logo || item.logoUrl || '')
      ),
      streamUrl,
      containerExtension,
    });
  }

  return results;
}

export function parseXtreamSeriesJson(
  payload: unknown,
  baseUrl: string,
  username: string,
  password: string,
  categoryMap?: Record<string, string>
): ParsedSeriesItem[] {
  const items: RawXtreamItem[] = Array.isArray(payload)
    ? payload
    : payload &&
        typeof payload === 'object' &&
        Array.isArray((payload as { series?: unknown[] }).series)
      ? (payload as { series: RawXtreamItem[] }).series
      : [];

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const results: ParsedSeriesItem[] = [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || item.title || '').trim();
    if (!name || isBogusChannelTitle(name)) continue;

    const rawSeriesId = item.series_id ?? item.id;
    if (
      rawSeriesId === undefined ||
      rawSeriesId === null ||
      String(rawSeriesId).trim() === ''
    ) {
      continue;
    }

    const seriesId = String(rawSeriesId).trim();
    const infoUrl =
      cleanBase && username && password
        ? `${cleanBase}/player_api.php?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}&action=get_series_info&series_id=${encodeURIComponent(seriesId)}`
        : '';

    const mappedCategory =
      item.category_id !== undefined && categoryMap
        ? categoryMap[String(item.category_id)]
        : undefined;

    const ratingRaw = item.rating ?? item.rating_5based;

    results.push({
      seriesId,
      name,
      category: String(
        item.category_name || item.category || item.group || mappedCategory || 'مسلسلات'
      ).trim(),
      coverUrl: String(
        item.cover || item.stream_icon || item.logo || item.logoUrl || ''
      ).trim(),
      infoUrl,
      rating: ratingRaw !== undefined && ratingRaw !== null ? String(ratingRaw).trim() : undefined,
    });
  }

  return results;
}

/**
 * Universal channel parser: accepts M3U (#EXTINF), JSON, or CSV/pipe lines
 * ("Channel Name | https://stream.ts | Category | Quality"), rejecting HTML & playlist URLs.
 */
export function parseChannelsAuto(
  content: string,
  options?: {
    baseUrl?: string;
    username?: string;
    password?: string;
    defaultCategory?: string;
    categoryMap?: Record<string, string>;
  }
): ParsedPlaylistItem[] {
  const inspection = inspectUpstreamResponseText(content);
  if (!inspection.ok || inspection.kind === 'html') return [];

  const trimmed = content.replace(/^\uFEFF/, '').trim();

  // 1. JSON array or { channels: [...] }
  if (inspection.kind === 'json') {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return parseXtreamJson(
        parsed,
        options?.baseUrl || '',
        options?.username || '',
        options?.password || '',
        options?.categoryMap
      );
    } catch {
      return [];
    }
  }

  // 2. Standard M3U format
  if (inspection.kind === 'm3u') {
    return parseM3UPlaylist(trimmed);
  }

  // 3. Delimited lines (pipe/CSV/tab) or genuine standalone media stream URLs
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
      const urlIdx = parts.findIndex(
        (p) => isValidStreamUrl(p) && !isPlaylistOrApiEndpointUrl(p)
      );
      if (urlIdx !== -1) {
        const streamUrl = parts[urlIdx];
        const rawTitle = (urlIdx === 0 ? parts[1] : parts[0])?.trim() || '';
        if (!rawTitle || isBogusChannelTitle(rawTitle)) continue;

        const category = parts[2] || defaultCat;
        const explicitQuality = parts[3]?.toUpperCase() as StreamQuality | undefined;
        const logoUrl = normalizeLogoUrl(parts[4] || '');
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
              explicitQuality &&
              explicitQuality !== 'UNKNOWN' &&
              validQualities.includes(explicitQuality)
                ? explicitQuality
                : detectQuality(rawTitle, streamUrl),
          });
        }
        continue;
      }
    }

    // Only accept standalone stream URL if it explicitly ends with a stream media extension (.m3u8/.ts/.mp4/.mkv)
    if (isValidStreamUrl(line) && !isPlaylistOrApiEndpointUrl(line)) {
      const urlObj = new URL(line);
      const lastSeg = urlObj.pathname.split('/').filter(Boolean).pop() || '';
      if (!/\.(m3u8|ts|mp4|mkv|flv)$/i.test(lastSeg)) continue;
      const rawTitle = lastSeg.replace(/\.(m3u8|ts|mp4|mkv|flv)$/i, '').trim();
      if (!rawTitle || /^\d+$/.test(rawTitle) || isBogusChannelTitle(rawTitle)) {
        continue;
      }
      const normalizedKey = normalizeChannelName(rawTitle);
      if (!normalizedKey) continue;
      results.push({
        rawTitle,
        normalizedKey,
        cleanName: extractCleanChannelTitle(rawTitle),
        category: defaultCat,
        logoUrl: '',
        streamUrl: line,
        quality: detectQuality(rawTitle, line),
      });
    }
  }

  return results;
}
