import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Lock,
  RefreshCw,
  Send,
  ShieldCheck,
  Split,
  Trash2,
  XCircle,
} from 'lucide-react';
import { evaluateDeviceAccess } from '../domain/deviceAccessEvaluator';
import { resolvePlaybackCandidates } from '../domain/playbackResolver';
import {
  buildProtectedCredentialsBundle,
  buildQamarSatManifest,
  buildSplitQamarSatExports,
} from '../domain/qamarManifestBuilder';
import {
  serializeVerifiedJson,
  validateQamarSatManifest,
} from '../domain/qamarManifestValidator';
import type {
  ChannelRecord,
  ChannelStreamRecord,
  DeviceRecord,
  SeriesItemRecord,
  ServerRecord,
  SubscriptionRecord,
  TombstoneRecord,
  VodItemRecord,
} from '../domain/types';
import {
  type CatalogMeta,
  clearAllTombstones,
  getAllTombstones,
  getCatalogMeta,
} from '../services/catalogStore';
import {
  listAllStreams,
  listChannels,
  listSeriesItems,
  listVodItems,
} from '../services/channelService';
import {
  listSubscriptions,
  subscribeDevicesLive,
} from '../services/deviceSubscriptionService';
import {
  fetchEncryptedCredentialsBackup,
  listServers,
  publishQamarSatManifest,
} from '../services/serverService';

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerJsonDownload(filename: string, jsonString: string): void {
  const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export const IntegrationManifestSection: React.FC<{
  canReadServers: boolean;
}> = ({ canReadServers }) => {
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRecord[]>([]);
  const [channels, setChannels] = useState<ChannelRecord[]>([]);
  const [streams, setStreams] = useState<ChannelStreamRecord[]>([]);
  const [vodItems, setVodItems] = useState<VodItemRecord[]>([]);
  const [seriesItems, setSeriesItems] = useState<SeriesItemRecord[]>([]);
  const [servers, setServers] = useState<ServerRecord[]>([]);
  const [tombstones, setTombstones] = useState<TombstoneRecord[]>([]);
  const [meta, setMeta] = useState<CatalogMeta | null>(null);

  const [tab, setTab] = useState<'unified' | 'diff' | 'inspector'>('unified');
  const [previewScope, setPreviewScope] = useState<'core' | 'sample_channels'>('core');
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [selectedChannelId, setSelectedChannelId] = useState('');

  const [publishing, setPublishing] = useState(false);
  const [downloadingVault, setDownloadingVault] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishSuccess, setPublishSuccess] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<
    'unified' | 'url' | 'device' | 'manifest' | null
  >(null);
  const [confirmClearTombstones, setConfirmClearTombstones] = useState(false);

  const sessionRef = useRef(0);

  const loadAll = useCallback(async () => {
    const reqId = ++sessionRef.current;
    try {
      const [subs, chs, sts, vod, ser, srvs, tombs, catMeta] = await Promise.all([
        listSubscriptions().catch(() => []),
        listChannels(15000).catch(() => []),
        listAllStreams(30000).catch(() => []),
        listVodItems(20000).catch(() => []),
        listSeriesItems(20000).catch(() => []),
        canReadServers ? listServers().catch(() => []) : Promise.resolve([]),
        getAllTombstones().catch(() => []),
        getCatalogMeta().catch(() => null),
      ]);
      if (reqId !== sessionRef.current) return;
      setSubscriptions(subs);
      setChannels(chs);
      setStreams(sts);
      setVodItems(vod);
      setSeriesItems(ser);
      setServers(srvs);
      setTombstones(tombs);
      setMeta(catMeta);
      if (chs[0]) setSelectedChannelId((prev) => prev || chs[0].id);
    } catch {
      // Handled per sub-call
    }
  }, [canReadServers]);

  useEffect(() => {
    void loadAll();

    const handleCatalogChanged = () => {
      void loadAll();
    };
    window.addEventListener('streamcore:catalog-changed', handleCatalogChanged);

    const unsub = subscribeDevicesLive(
      (rows) => {
        setDevices(rows);
        if (rows[0]) setSelectedDeviceId((prev) => prev || rows[0].deviceId);
      },
      () => undefined
    );
    return () => {
      window.removeEventListener(
        'streamcore:catalog-changed',
        handleCatalogChanged
      );
      unsub();
    };
  }, [loadAll]);

  const qamarManifest = useMemo(
    () =>
      buildQamarSatManifest({
        version: meta?.version ?? 1,
        updatedAt: meta?.updatedAt,
        servers,
        channels,
        streams,
        vodItems,
        seriesItems,
        tombstones,
        devices,
        subscriptions,
      }),
    [
      meta,
      servers,
      channels,
      streams,
      vodItems,
      seriesItems,
      tombstones,
      devices,
      subscriptions,
    ]
  );

  const protectedBundle = useMemo(
    () =>
      buildProtectedCredentialsBundle({
        version: qamarManifest.version,
        updatedAt: qamarManifest.updatedAt,
        servers,
        streams,
        vodItems,
        seriesItems,
      }),
    [qamarManifest.version, qamarManifest.updatedAt, servers, streams, vodItems, seriesItems]
  );

  const validation = useMemo(
    () => validateQamarSatManifest(qamarManifest, servers),
    [qamarManifest, servers]
  );

  const splitExports = useMemo(
    () => buildSplitQamarSatExports(qamarManifest),
    [qamarManifest]
  );

  const publicEndpointUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/api/qamar-sat.json';
    return `${window.location.origin}/api/qamar-sat.json`;
  }, []);

  const hasUnpublishedChanges =
    meta?.lastPublishedVersion == null ||
    meta.lastPublishedVersion !== qamarManifest.version;

  const previewText = useMemo(() => {
    if (previewScope === 'core') {
      return serializeVerifiedJson(splitExports.core, true).jsonString;
    }
    const sampleChannels = qamarManifest.channels.slice(0, 20);
    return serializeVerifiedJson(
      {
        part: 'channels_preview_only',
        totalChannels: qamarManifest.channels.length,
        shownChannels: sampleChannels.length,
        channels: sampleChannels,
      },
      true
    ).jsonString;
  }, [previewScope, splitExports.core, qamarManifest.channels]);

  const deviceStatusOutput = useMemo(() => {
    const dev = devices.find((d) => d.deviceId === selectedDeviceId) || null;
    const sub = dev?.subscriptionId
      ? subscriptions.find((s) => s.id === dev.subscriptionId) || null
      : null;
    const activeCount = dev?.subscriptionId
      ? devices.filter(
          (d) => d.subscriptionId === dev.subscriptionId && d.status === 'active'
        ).length
      : 0;

    return evaluateDeviceAccess({
      device: dev,
      subscription: sub,
      activeDevicesInSubscriptionCount: activeCount,
    });
  }, [devices, subscriptions, selectedDeviceId]);

  const playbackManifestOutput = useMemo(() => {
    const ch = channels.find((c) => c.id === selectedChannelId) || null;
    if (!ch) {
      return {
        allowed: false,
        reason: 'اختر قناة لعرض مخرج التشغيل المرتب.',
        candidates: [],
      };
    }

    if (!deviceStatusOutput.allowed) {
      return {
        allowed: false,
        deviceId: deviceStatusOutput.deviceId,
        paywallRequired: true,
        blockReason: deviceStatusOutput.userMessage,
        channelId: ch.id,
        channelName: ch.name,
        candidates: [],
      };
    }

    return resolvePlaybackCandidates({
      channel: ch,
      streams,
      servers,
    });
  }, [channels, streams, servers, selectedChannelId, deviceStatusOutput]);

  const copyText = async (
    key: 'unified' | 'url' | 'device' | 'manifest',
    text: string
  ) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleVerifiedFullCopy = async () => {
    if (!validation.valid) {
      setPublishError(validation.errors[0] || 'لا يمكن النسخ لوجود أخطاء في التحقق.');
      return;
    }
    try {
      const verified = serializeVerifiedJson(qamarManifest, false);
      await copyText('unified', verified.jsonString);
    } catch (err) {
      setPublishError(
        err instanceof Error ? err.message : 'فشل التحقق من JSON الكامل.'
      );
    }
  };

  const handleDownloadVerified = (
    filename: string,
    payload: unknown
  ) => {
    setPublishError(null);
    if (!validation.valid) {
      setPublishError(
        validation.errors[0] || 'التصدير محظور بسبب أخطاء التحقق.'
      );
      return;
    }
    try {
      const verified = serializeVerifiedJson(payload, false);
      triggerJsonDownload(filename, verified.jsonString);
    } catch (err) {
      setPublishError(
        err instanceof Error ? err.message : 'تعذر التحقق من صلاحية ملف JSON قبل التحميل.'
      );
    }
  };

  const handleDownloadEncryptedVault = async () => {
    setDownloadingVault(true);
    setPublishError(null);
    try {
      const encryptedJson = await fetchEncryptedCredentialsBackup();
      triggerJsonDownload(
        `qamar-sat-v${qamarManifest.version}-credentials.enc.json`,
        encryptedJson
      );
    } catch (err) {
      setPublishError(
        err instanceof Error
          ? err.message
          : 'تعذر تحميل حزمة بيانات الدخول المشفرة. انشر التحديث أولاً.'
      );
    } finally {
      setDownloadingVault(false);
    }
  };

  const handlePublishNow = async () => {
    if (!validation.valid) {
      setPublishError(
        validation.errors[0] || 'لا يمكن النشر: فشل التحقق قبل التصدير.'
      );
      return;
    }
    setPublishing(true);
    setPublishError(null);
    setPublishSuccess(null);
    try {
      const res = await publishQamarSatManifest({
        manifest: qamarManifest,
        protectedCredentials: protectedBundle,
        sourceServers: servers,
      });
      await loadAll();
      setPublishSuccess(
        `تم نشر الإصدار v${res.version} (${formatByteSize(res.byteLength)}) وتم عزل وتشفير بيانات السيرفرات في المسار المحمي.`
      );
    } catch (err) {
      setPublishError(
        err instanceof Error
          ? err.message
          : 'تعذر نشر ملف التكامل على الخادم.'
      );
    } finally {
      setPublishing(false);
    }
  };

  const handleClearTombstones = async () => {
    await clearAllTombstones();
    setConfirmClearTombstones(false);
    await loadAll();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            مخرجات التكامل الموحدة لتطبيق قمر سات (JSON)
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            توليد وفحص كامل لمخرجات قمر سات بـ <code dir="ltr">JSON.parse()</code> مع عزل
            بيانات السيرفرات الحساسة في مسار مشفر وتقييد صلاحية الأجهزة تلقائياً،
            ودعم التصدير المقسّم لتفادي البتر في القوائم الضخمة.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg cursor-pointer shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>تحديث القراءة</span>
        </button>
      </div>

      {/* Pre-Export Verification Gate Card */}
      <div
        className={`border rounded-xl p-5 space-y-4 ${
          validation.valid
            ? 'bg-emerald-50/50 border-emerald-200'
            : 'bg-red-50 border-red-200'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {validation.valid ? (
              <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0" />
            ) : (
              <XCircle className="w-5 h-5 text-red-700 shrink-0" />
            )}
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                ملخص التحقق قبل التصدير (Pre-Export Verification)
              </h3>
              <p className="text-xs text-slate-600">
                {validation.valid
                  ? 'بنية JSON مكتملة ومغلقة (JSON.parse ناجح) · الصلاحيات والبيانات مطابقة للشروط الأمنية.'
                  : 'تم حظر التصدير والنشر تلقائياً لوجود أخطاء حرجة في البنية أو الصلاحيات أو الأمان.'}
              </p>
            </div>
          </div>

          <div
            dir="ltr"
            className="px-3 py-1 bg-white border border-slate-200 rounded-lg text-xs font-mono tabular-nums text-slate-800"
          >
            Verified JSON: {formatByteSize(validation.byteLength)}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <div className="text-slate-500">القنوات والروابط</div>
            <div className="mt-1 font-bold font-mono tabular-nums text-slate-900">
              {validation.stats.channelsCount} / {validation.stats.streamsCount}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <div className="text-slate-500">الأفلام والمسلسلات</div>
            <div className="mt-1 font-bold font-mono tabular-nums text-slate-900">
              {validation.stats.vodCount} VOD · {validation.stats.seriesCount}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <div className="text-slate-500">الأجهزة الصالحة</div>
            <div className="mt-1 font-bold font-mono tabular-nums text-slate-900">
              {validation.stats.approvedDevicesCount} / {validation.stats.devicesCount}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <div className="text-slate-500">تضارب الصلاحيات</div>
            <div
              className={`mt-1 font-bold font-mono tabular-nums ${
                validation.stats.expirationConflictsCount === 0
                  ? 'text-emerald-700'
                  : 'text-red-700'
              }`}
            >
              {validation.stats.expirationConflictsCount === 0
                ? '0 (سليم)'
                : `${validation.stats.expirationConflictsCount} تضارب`}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <div className="text-slate-500">فحص التسرب الأمني</div>
            <div
              className={`mt-1 font-bold font-mono tabular-nums ${
                validation.stats.leakedCredentialMatchesCount === 0
                  ? 'text-emerald-700'
                  : 'text-red-700'
              }`}
            >
              {validation.stats.leakedCredentialMatchesCount === 0
                ? 'آمن ومفصول'
                : `${validation.stats.leakedCredentialMatchesCount} تسرب`}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <div className="text-slate-500">جودة UNKNOWN / شعار فارغ</div>
            <div className="mt-1 font-bold font-mono tabular-nums text-amber-700">
              {validation.stats.unknownQualityCount} / {validation.stats.emptyLogoCount}
            </div>
          </div>
        </div>

        {validation.errors.length > 0 && (
          <div className="space-y-1.5 pt-1">
            {validation.errors.map((errMsg, idx) => (
              <div
                key={idx}
                className="flex items-start gap-2 text-xs text-red-800 font-medium"
              >
                <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{errMsg}</span>
              </div>
            ))}
          </div>
        )}

        {validation.warnings.length > 0 && (
          <div className="space-y-1 pt-1">
            {validation.warnings.map((warn, idx) => (
              <div
                key={idx}
                className="flex items-start gap-2 text-xs text-amber-800"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                <span>{warn}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Unified Qamar Sat Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">إصدار التحديث (version)</div>
          <div className="mt-1 flex items-center gap-2">
            <span className="text-lg font-bold font-mono tabular-nums text-slate-900">
              v{qamarManifest.version}
            </span>
            <span
              className={`text-[11px] font-medium ${
                hasUnpublishedChanges ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {hasUnpublishedChanges ? 'تحديث بانتظار النشر' : 'منشور ومطابق'}
            </span>
          </div>
          <div dir="ltr" className="text-[11px] font-mono text-slate-400 mt-1 truncate">
            {qamarManifest.updatedAt}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">السيرفرات الفعّالة</div>
          <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
            {qamarManifest.summary.activeServersCount}
          </div>
          <div className="text-[11px] text-emerald-700 mt-1 flex items-center gap-1">
            <Lock className="w-3 h-3" />
            <span>بيانات الدخول معزولة</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">المحتوى المبقَى عليه</div>
          <div className="mt-1 text-sm font-bold tabular-nums text-slate-900">
            {qamarManifest.summary.activeChannelsCount} قناة ·{' '}
            {qamarManifest.summary.vodCount} VOD ·{' '}
            {qamarManifest.summary.seriesCount} مسلسل
          </div>
          <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
            إجمالي الروابط المباشرة: {qamarManifest.summary.activeStreamsCount}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">سجل المحذوفات للتطبيق</div>
          <div className="mt-1 text-sm font-bold tabular-nums text-red-700">
            {qamarManifest.summary.deletedServersCount} سيرفر ·{' '}
            {qamarManifest.summary.deletedItemsCount} عنصر
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            deletedServerIds & deletedItemIds
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">الأجهزة والاشتراكات</div>
          <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900">
            {qamarManifest.summary.approvedDevicesCount} /{' '}
            {qamarManifest.summary.approvedSubscriptionsCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            مقيدة بسقف الاشتراك: {validation.stats.clampedDevicesCount}
          </div>
        </div>
      </div>

      {/* Direct Publish Endpoint + Verified Full & Split Export Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1 min-w-0 flex-1">
            <div className="text-xs font-semibold text-slate-700">
              رابط ملف التهيئة العام الخالي من كلمات المرور (Public Manifest URL)
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code
                dir="ltr"
                className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg font-mono text-xs text-slate-800 truncate max-w-xl"
              >
                {publicEndpointUrl}
              </code>
              <button
                type="button"
                onClick={() => copyText('url', publicEndpointUrl)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg cursor-pointer"
              >
                {copiedKey === 'url' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>تم نسخ الرابط</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>نسخ الرابط</span>
                  </>
                )}
              </button>
              <a
                href="/api/qamar-sat.json"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:underline"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>فتح الرابط</span>
              </a>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={publishing || !validation.valid}
              onClick={handlePublishNow}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                {publishing ? 'جاري النشر...' : 'نشر وتشفير التحديث الآن'}
              </span>
            </button>

            <button
              type="button"
              disabled={!validation.valid}
              onClick={() =>
                handleDownloadVerified(
                  `qamar-sat-v${qamarManifest.version}.json`,
                  qamarManifest
                )
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 text-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-blue-700" />
              <span>تحميل الملف الكامل</span>
            </button>

            <button
              type="button"
              disabled={!validation.valid}
              onClick={handleVerifiedFullCopy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 text-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
            >
              {copiedKey === 'unified' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span>تم نسخ JSON الكامل</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-slate-500" />
                  <span>نسخ JSON الكامل</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Split Exports & Protected Vault Row */}
        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
              <Split className="w-3.5 h-3.5 text-slate-500" />
              <span>التصدير الجزئي لتفادي بتر البيانات الضخمة:</span>
            </span>

            <button
              type="button"
              disabled={!validation.valid}
              onClick={() =>
                handleDownloadVerified(
                  `qamar-sat-v${qamarManifest.version}-core.json`,
                  splitExports.core
                )
              }
              className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 hover:bg-slate-100 disabled:opacity-50 rounded-md text-slate-800 cursor-pointer"
            >
              Core الأساسي
            </button>
            <button
              type="button"
              disabled={!validation.valid}
              onClick={() =>
                handleDownloadVerified(
                  `qamar-sat-v${qamarManifest.version}-streams.json`,
                  splitExports.channelsAndStreams
                )
              }
              className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 hover:bg-slate-100 disabled:opacity-50 rounded-md text-slate-800 cursor-pointer"
            >
              القنوات والروابط ({splitExports.channelsAndStreams.streamsCount})
            </button>
            <button
              type="button"
              disabled={!validation.valid}
              onClick={() =>
                handleDownloadVerified(
                  `qamar-sat-v${qamarManifest.version}-library.json`,
                  splitExports.library
                )
              }
              className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 hover:bg-slate-100 disabled:opacity-50 rounded-md text-slate-800 cursor-pointer"
            >
              الأفلام والمسلسلات ({splitExports.library.vodCount + splitExports.library.seriesCount})
            </button>
          </div>

          {canReadServers && (
            <button
              type="button"
              disabled={downloadingVault}
              onClick={handleDownloadEncryptedVault}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Lock className="w-3.5 h-3.5 text-emerald-400" />
              <span>
                {downloadingVault
                  ? 'جاري التنزيل...'
                  : 'تنزيل بيانات السيرفرات المشفرة (AES-256-GCM)'}
              </span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] text-slate-500 pt-1">
          <div dir="ltr" className="font-mono">
            Split APIs: /api/qamar-sat/core.json · /streams.json · /library.json
          </div>
          <div dir="ltr" className="font-mono md:text-end">
            Protected Vault (Bearer Auth): /api/qamar-sat/protected-credentials
          </div>
        </div>

        {publishError && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
            {publishError}
          </div>
        )}
        {publishSuccess && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800">
            {publishSuccess}
          </div>
        )}
      </div>

      {/* View Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
        <button
          type="button"
          onClick={() => setTab('unified')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
            tab === 'unified'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          معاينة ملف قمر سات الآمن (JSON)
        </button>
        <button
          type="button"
          onClick={() => setTab('diff')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
            tab === 'diff'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          السيرفرات المحمية والمحذوفات ({qamarManifest.deletedServerIds.length + qamarManifest.deletedItemIds.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('inspector')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
            tab === 'inspector'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          فحص جهاز وقناة (Access & Playback)
        </button>
      </div>

      {tab === 'unified' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                معاينة البنية العامة الآمنة (v{qamarManifest.version}) — خالية من بيانات الدخول
              </h3>
              <p className="text-xs text-slate-500">
                تعرض المعاينة قسم <code dir="ltr">Core</code> أو عينة قنوات لسلامة أداء المتصفح، بينما ملفات التحميل والنسخ والنشر تتضمن كامل البيانات المختبرة بـ <code dir="ltr">JSON.parse()</code>.
              </p>
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
              <button
                type="button"
                onClick={() => setPreviewScope('core')}
                className={`px-2.5 py-1 rounded cursor-pointer ${
                  previewScope === 'core'
                    ? 'bg-white font-semibold text-slate-900 shadow-sm'
                    : 'text-slate-600'
                }`}
              >
                Core الأساسي
              </button>
              <button
                type="button"
                onClick={() => setPreviewScope('sample_channels')}
                className={`px-2.5 py-1 rounded cursor-pointer ${
                  previewScope === 'sample_channels'
                    ? 'bg-white font-semibold text-slate-900 shadow-sm'
                    : 'text-slate-600'
                }`}
              >
                عينة القنوات (20)
              </button>
            </div>
          </div>
          <pre
            dir="ltr"
            className="p-4 bg-slate-900 text-slate-100 rounded-lg font-mono text-xs overflow-x-auto max-h-[540px] leading-relaxed"
          >
            {previewText}
          </pre>
        </div>
      )}

      {tab === 'diff' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Active Servers Overview (Sanitized Hosts + Protected Credentials Count) */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                السيرفرات الفعّالة في الملف العام ({qamarManifest.servers.length})
              </h3>
              <span className="inline-flex items-center gap-1 text-xs text-emerald-700 font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>كلمات المرور معزولة ومشفرة</span>
              </span>
            </div>
            {qamarManifest.servers.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">
                لا توجد سيرفرات فعّالة حالياً.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {qamarManifest.servers.map((srv) => (
                  <div
                    key={srv.serverId}
                    className="py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900">
                        #{srv.priority} · {srv.name}
                      </div>
                      <div dir="ltr" className="font-mono text-slate-500 truncate">
                        {srv.host} · credentialsProtected: true
                      </div>
                    </div>
                    <div className="text-slate-700 font-mono tabular-nums shrink-0">
                      {srv.channelCount} قناة · {srv.vodCount} VOD ·{' '}
                      {srv.seriesCount} مسلسل
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Explicit Deletion Tombstones */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900">
                سجل المعرّفات المحذوفة (Tombstones)
              </h3>
              {qamarManifest.tombstones.length > 0 && (
                confirmClearTombstones ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleClearTombstones}
                      className="px-2.5 py-1 text-xs font-semibold bg-red-600 text-white rounded cursor-pointer"
                    >
                      تأكيد تفريغ السجل
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearTombstones(false)}
                      className="px-2 py-1 text-xs border border-slate-200 rounded cursor-pointer"
                    >
                      إلغاء
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearTombstones(true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-red-700 hover:bg-red-50 rounded cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>تنظيف السجل</span>
                  </button>
                )
              )}
            </div>

            <div className="space-y-2 text-xs">
              <div className="p-3 bg-red-50/60 border border-red-200 rounded-lg">
                <div className="font-semibold text-red-900 mb-1">
                  deletedServerIds ({qamarManifest.deletedServerIds.length})
                </div>
                <div dir="ltr" className="font-mono text-red-800 break-all">
                  {qamarManifest.deletedServerIds.length > 0
                    ? qamarManifest.deletedServerIds.join(', ')
                    : '— لا يوجد —'}
                </div>
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg max-h-60 overflow-y-auto">
                <div className="font-semibold text-slate-800 mb-1">
                  deletedItemIds ({qamarManifest.deletedItemIds.length})
                </div>
                <div dir="ltr" className="font-mono text-slate-700 break-all">
                  {qamarManifest.deletedItemIds.length > 0
                    ? qamarManifest.deletedItemIds.slice(0, 120).join(', ') +
                      (qamarManifest.deletedItemIds.length > 120
                        ? ` ... (+${qamarManifest.deletedItemIds.length - 120})`
                        : '')
                    : '— لا يوجد —'}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'inspector' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Device Access Status JSON */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  1. مخرج حالة تفعيل الجهاز (Device Access Status)
                </h3>
                <p className="text-xs text-slate-500">
                  يحدد السماح وتقييد تاريخ الانتهاء تلقائياً بسقف الاشتراك
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  copyText('device', JSON.stringify(deviceStatusOutput, null, 2))
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                {copiedKey === 'device' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>تم النسخ</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-slate-500" />
                    <span>نسخ JSON</span>
                  </>
                )}
              </button>
            </div>

            <select
              aria-label="اختيار جهاز لمعاينة JSON"
              value={selectedDeviceId}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
            >
              <option value="">-- اختر جهازاً --</option>
              {devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.deviceName} ({d.deviceId})
                </option>
              ))}
            </select>

            <pre
              dir="ltr"
              className="p-4 bg-slate-900 text-slate-100 rounded-lg font-mono text-xs overflow-x-auto max-h-96 leading-relaxed"
            >
              {JSON.stringify(deviceStatusOutput, null, 2)}
            </pre>
          </div>

          {/* Playback Manifest JSON */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  2. مخرج قائمة تشغيل القناة (Playback Manifest)
                </h3>
                <p className="text-xs text-slate-500">
                  يربط قرار الجهاز مع ترتيب البدائل (يحجب القنوات عند الفصل)
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  copyText(
                    'manifest',
                    JSON.stringify(playbackManifestOutput, null, 2)
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                {copiedKey === 'manifest' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>تم النسخ</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-slate-500" />
                    <span>نسخ JSON</span>
                  </>
                )}
              </button>
            </div>

            <select
              aria-label="اختيار قناة لمعاينة Playback Manifest"
              value={selectedChannelId}
              onChange={(e) => setSelectedChannelId(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
            >
              <option value="">-- اختر قناة --</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.category})
                </option>
              ))}
            </select>

            <pre
              dir="ltr"
              className="p-4 bg-slate-900 text-slate-100 rounded-lg font-mono text-xs overflow-x-auto max-h-96 leading-relaxed"
            >
              {JSON.stringify(playbackManifestOutput, null, 2)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
