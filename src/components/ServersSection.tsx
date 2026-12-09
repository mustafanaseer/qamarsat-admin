import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FileUp,
  Globe,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  inspectUpstreamResponseText,
  parseChannelsAuto,
  parseXtreamCategories,
  parseXtreamSeriesJson,
  parseXtreamVodJson,
} from '../domain/playlistParser';
import {
  type ParsedServerInput,
  parseServersFromText,
} from '../domain/serverImportParser';
import type { ParsedPlaylistItem, ServerRecord, ServerType } from '../domain/types';
import {
  buildServerApiEndpoints,
  deleteServer,
  fetchServerPlaylistFromBrowser,
  fetchServerPlaylistViaProxy,
  listServers,
  markServerSyncError,
  resetServerHealth,
  saveManyServers,
  saveServer,
  syncParsedItemsToFirestore,
  syncSeriesItemsToCatalog,
  syncVodItemsToFirestore,
} from '../services/serverService';
import { ServerImportModal } from './ServerImportModal';

interface ServersSectionProps {
  onServersChanged?: () => void;
}

export const ServersSection: React.FC<ServersSectionProps> = ({
  onServersChanged,
}) => {
  const [servers, setServers] = useState<ServerRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [failedServer, setFailedServer] = useState<ServerRecord | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [showSecrets, setShowSecrets] = useState<Record<string, boolean>>({});
  const [syncingId, setSyncingId] = useState<string | null>(null);

  // Add/Edit modal state
  const [editingServer, setEditingServer] = useState<Partial<ServerRecord> | null>(
    null
  );
  const [isNewServer, setIsNewServer] = useState(true);
  const [savingForm, setSavingForm] = useState(false);

  // Per-server Manual JSON / M3U / VOD / Series fallback modal
  const [manualServer, setManualServer] = useState<ServerRecord | null>(null);
  const [manualMode, setManualMode] = useState<'auto' | 'live' | 'vod' | 'series'>('auto');
  const [manualCatsText, setManualCatsText] = useState('');
  const [manualText, setManualText] = useState('');
  const [manualFileName, setManualFileName] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [importingManual, setImportingManual] = useState(false);
  const [copiedApiKey, setCopiedApiKey] = useState<string | null>(null);
  const [confirmDeleteServerId, setConfirmDeleteServerId] = useState<string | null>(null);

  // Bulk IPTV accounts import modal
  const [showImportServersModal, setShowImportServersModal] = useState(false);

  const sessionRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadServers = async () => {
    const reqId = ++sessionRef.current;
    setLoading(true);
    setError(null);
    try {
      const rows = await listServers();
      if (reqId !== sessionRef.current) return;
      setServers(rows);
    } catch (err) {
      if (reqId !== sessionRef.current) return;
      setError(err instanceof Error ? err.message : 'تعذر تحميل قائمة السيرفرات.');
    } finally {
      if (reqId === sessionRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void loadServers();
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const manualEndpoints = useMemo(
    () => (manualServer ? buildServerApiEndpoints(manualServer) : null),
    [manualServer]
  );

  const openManualModal = (srv: ServerRecord) => {
    setManualServer(srv);
    setManualMode('auto');
    setManualCatsText('');
    setManualText('');
    setManualFileName('');
    setManualError(null);
  };

  const copyApiUrl = async (key: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedApiKey(key);
      setTimeout(() => setCopiedApiKey(null), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const handleSyncNow = async (srv: ServerRecord) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSyncingId(srv.id);
    setError(null);
    setFailedServer(null);
    setFeedback(null);
    try {
      const {
        items,
        vodItems,
        seriesItems,
        totalFound,
        vodFound,
        seriesFound,
        truncated,
      } = await fetchServerPlaylistViaProxy(srv, controller.signal);

      if (items.length === 0 && vodItems.length === 0 && seriesItems.length === 0) {
        throw new Error(
          'لم يتم العثور على قنوات أو أفلام أو مسلسلات صالحة في استجابة السيرفر. استخدم نافذة API واللصق اليدوي.'
        );
      }

      const res =
        items.length > 0
          ? await syncParsedItemsToFirestore({ server: srv, items })
          : { channelsCount: 0, streamsCount: 0 };

      const savedVod =
        vodItems.length > 0
          ? await syncVodItemsToFirestore({ server: srv, items: vodItems })
          : 0;

      const savedSeries =
        seriesItems.length > 0
          ? await syncSeriesItemsToCatalog({ server: srv, items: seriesItems })
          : 0;

      await loadServers();
      onServersChanged?.();
      setFeedback(
        `تمت مزامنة ${res.streamsCount} قناة مباشرة (في ${res.channelsCount} قناة موحدة)` +
          (savedVod > 0 ? ` و ${savedVod} فيلم VOD` : '') +
          (savedSeries > 0 ? ` و ${savedSeries} مسلسل` : '') +
          ` من ${srv.name}` +
          (truncated
            ? ` (إجمالي المصدر: ${totalFound} مباشر / ${vodFound} VOD / ${seriesFound} مسلسلات)`
            : '') +
          '.'
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg =
        err instanceof Error
          ? err.message
          : 'فشلت المزامنة المباشرة. افتح رابط API في نافذة جديدة ثم الصق الاستجابة.';
      await markServerSyncError(srv.id, msg).catch(() => undefined);
      await loadServers();
      setFailedServer(srv);
      setError(`${srv.name}: ${msg}`);
    } finally {
      if (!controller.signal.aborted) {
        setSyncingId(null);
      }
    }
  };

  const handleBrowserSync = async (srv: ServerRecord) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSyncingId(srv.id);
    setError(null);
    setFailedServer(null);
    setFeedback(null);
    try {
      const { items, vodItems, seriesItems } = await fetchServerPlaylistFromBrowser(
        srv,
        controller.signal
      );
      if (items.length === 0 && vodItems.length === 0 && seriesItems.length === 0) {
        throw new Error('لم ترجع أي قنوات أو محتوى صالح من المتصفح.');
      }

      const res =
        items.length > 0
          ? await syncParsedItemsToFirestore({ server: srv, items })
          : { channelsCount: 0, streamsCount: 0 };

      const savedVod =
        vodItems.length > 0
          ? await syncVodItemsToFirestore({ server: srv, items: vodItems })
          : 0;

      const savedSeries =
        seriesItems.length > 0
          ? await syncSeriesItemsToCatalog({ server: srv, items: seriesItems })
          : 0;

      await loadServers();
      onServersChanged?.();
      setFeedback(
        `تم جلب ${res.streamsCount} قناة مباشرة` +
          (savedVod > 0 ? ` و ${savedVod} فيلم VOD` : '') +
          (savedSeries > 0 ? ` و ${savedSeries} مسلسل` : '') +
          ` عبر المتصفح وتوحيدها في ${res.channelsCount} قناة.`
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg =
        err instanceof Error
          ? err.message
          : 'حجب المتصفح الاتصال المباشر (Mixed Content أو CORS). افتح رابط API في نافذة جديدة والصق الاستجابة.';
      setFailedServer(srv);
      setError(`${srv.name}: ${msg}`);
    } finally {
      if (!controller.signal.aborted) {
        setSyncingId(null);
      }
    }
  };

  const handleManualFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setManualError(null);
    setManualFileName(file.name);
    try {
      const content = await file.text();
      setManualText(content);
    } catch {
      setManualError('تعذر قراءة الملف المختار.');
    }
  };

  const handleManualImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualServer) return;
    setImportingManual(true);
    setManualError(null);
    setError(null);
    setFeedback(null);

    try {
      const inspection = inspectUpstreamResponseText(manualText);
      if (!inspection.ok) {
        throw new Error(
          inspection.message ||
            'يرجى لصق استجابة JSON أو M3U صالحة أو رفع ملف من جهازك.'
        );
      }

      const categoryMap = manualCatsText.trim()
        ? parseXtreamCategories(manualCatsText)
        : undefined;

      const endpoints = buildServerApiEndpoints(manualServer);
      const trimmed = manualText.replace(/^\uFEFF/, '').trim();

      // Detect whether pasted payload is Series, VOD, or Live channels
      let detectedKind: 'live' | 'vod' | 'series' =
        manualMode === 'auto' ? 'live' : manualMode;
      if (manualMode === 'auto' && inspection.kind === 'json') {
        try {
          const preview = JSON.parse(trimmed) as unknown;
          const first = Array.isArray(preview) ? preview[0] : null;
          if (first && typeof first === 'object') {
            if ('series_id' in first) {
              detectedKind = 'series';
            } else if (
              (first as { stream_type?: string }).stream_type === 'movie' ||
              'container_extension' in first
            ) {
              detectedKind = 'vod';
            }
          }
        } catch {
          // Handled below
        }
      }

      if (detectedKind === 'series') {
        if (inspection.kind !== 'json') {
          throw new Error('استيراد المسلسلات يتطلب لصق استجابة JSON من get_series.');
        }
        const parsedSeriesJson = JSON.parse(trimmed) as unknown;
        const seriesItems = parseXtreamSeriesJson(
          parsedSeriesJson,
          endpoints.cleanBase,
          manualServer.username,
          manualServer.password,
          categoryMap
        );
        if (seriesItems.length === 0) {
          throw new Error('لم يتم العثور على مسلسلات صالحة داخل استجابة JSON.');
        }
        const savedCount = await syncSeriesItemsToCatalog({
          server: manualServer,
          items: seriesItems,
        });
        setManualServer(null);
        setManualText('');
        setManualCatsText('');
        setManualFileName('');
        await loadServers();
        onServersChanged?.();
        setFeedback(`تم استيراد ${savedCount} مسلسل إلى مكتبة ${manualServer.name}.`);
        return;
      }

      if (detectedKind === 'vod') {
        if (inspection.kind !== 'json') {
          throw new Error('استيراد مكتبة الأفلام (VOD) يتطلب لصق استجابة JSON من get_vod_streams.');
        }
        const parsedVod = JSON.parse(trimmed) as unknown;
        const vodItems = parseXtreamVodJson(
          parsedVod,
          endpoints.cleanBase,
          manualServer.username,
          manualServer.password,
          categoryMap
        );
        if (vodItems.length === 0) {
          throw new Error('لم يتم العثور على عناصر VOD صالحة داخل ملف JSON.');
        }
        const savedCount = await syncVodItemsToFirestore({
          server: manualServer,
          items: vodItems,
        });
        setManualServer(null);
        setManualText('');
        setManualCatsText('');
        setManualFileName('');
        await loadServers();
        onServersChanged?.();
        setFeedback(`تم استيراد ${savedCount} فيلم إلى مكتبة VOD الخاصة بـ ${manualServer.name}.`);
        return;
      }

      const items = parseChannelsAuto(trimmed, {
        baseUrl: endpoints.cleanBase,
        username: manualServer.username,
        password: manualServer.password,
        categoryMap,
      });

      if (items.length === 0) {
        throw new Error(
          'لم يتم التعرف على قنوات صالحة داخل النص. تأكد من عدم لصق صفحة HTML أو رابط get.php منفرد.'
        );
      }

      const res = await syncParsedItemsToFirestore({
        server: manualServer,
        items,
      });

      setManualServer(null);
      setManualText('');
      setManualCatsText('');
      setManualFileName('');
      await loadServers();
      onServersChanged?.();
      setFeedback(
        `تم الاستيراد بنجاح: ${res.streamsCount} رابط بث في ${res.channelsCount} قناة لسيرفر ${manualServer.name}.`
      );
    } catch (err) {
      setManualError(
        err instanceof Error ? err.message : 'تعذر تحليل المحتوى المستورد.'
      );
    } finally {
      setImportingManual(false);
    }
  };

  const handleBulkImportServers = async (items: ParsedServerInput[]) => {
    const count = await saveManyServers(items);
    await loadServers();
    onServersChanged?.();
    setFeedback(`تم استيراد وحفظ ${count} سيرفر في قاعدة البيانات.`);
  };

  const handleImportPlaylistAsServer = async (params: {
    server: ParsedServerInput;
    items: ParsedPlaylistItem[];
  }) => {
    await saveManyServers([params.server]);
    const loaded = await listServers();
    const created = loaded.find((s) => s.id === params.server.id);
    if (created) {
      const res = await syncParsedItemsToFirestore({
        server: created,
        items: params.items,
      });
      await loadServers();
      onServersChanged?.();
      setFeedback(
        `تم إنشاء السيرفر "${created.name}" واستيراد ${res.streamsCount} رابط في ${res.channelsCount} قناة.`
      );
    }
  };

  const handleFillSingleFromCredentialFile = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file || !editingServer) return;
    try {
      const text = await file.text();
      const parsed = parseServersFromText(text, servers.length + 1);
      if (parsed.length === 0) {
        setError('لم يتم العثور على بيانات دخول IPTV صالحة داخل الملف.');
        return;
      }
      if (parsed.length > 1) {
        setEditingServer(null);
        setShowImportServersModal(true);
        setFeedback(`الملف يحتوي على ${parsed.length} حسابات — استخدم نافذة الاستيراد الجماعي.`);
        return;
      }
      const first = parsed[0];
      setEditingServer({
        ...editingServer,
        name: first.name,
        baseUrl: first.baseUrl,
        m3uUrl: first.m3uUrl || '',
        username: first.username,
        password: first.password,
        type: first.type,
      });
    } catch {
      setError('تعذر قراءة ملف تسجيل الدخول.');
    }
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingServer) return;
    setSavingForm(true);
    setError(null);
    try {
      const rawId =
        editingServer.id ||
        `srv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      await saveServer({
        id: rawId,
        name: editingServer.name || '',
        baseUrl: editingServer.baseUrl || '',
        m3uUrl: editingServer.m3uUrl || '',
        username: editingServer.username || '',
        password: editingServer.password || '',
        type: (editingServer.type as ServerType) || 'xtream',
        priority: Number(editingServer.priority ?? 1),
        isActive: editingServer.isActive ?? true,
        isNew: isNewServer,
      });
      setEditingServer(null);
      await loadServers();
      onServersChanged?.();
      setFeedback(isNewServer ? 'تمت إضافة السيرفر بنجاح.' : 'تم تحديث السيرفر.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ السيرفر.');
    } finally {
      setSavingForm(false);
    }
  };

  const handleDelete = async (srv: ServerRecord) => {
    setError(null);
    try {
      const wiped = await deleteServer(srv.id);
      setConfirmDeleteServerId(null);
      await loadServers();
      onServersChanged?.();
      setFeedback(
        `تم مسح السيرفر "${srv.name}" وبيانات دخوله بالكامل (${wiped.deletedStreams} رابط مباشر، ${wiped.deletedVod} فيلم، ${wiped.deletedSeries} مسلسل) وتسجيله كمحذوف في ملف قمر سات.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف السيرفر.');
    }
  };

  const handleAdjustPriority = async (srv: ServerRecord, delta: number) => {
    setError(null);
    try {
      await saveServer({
        ...srv,
        priority: Math.max(1, Math.min(1000, srv.priority + delta)),
        isNew: false,
      });
      await loadServers();
      onServersChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تغيير أولوية السيرفر.');
    }
  };

  const handleToggleActive = async (srv: ServerRecord) => {
    setError(null);
    try {
      await saveServer({
        ...srv,
        isActive: !srv.isActive,
        isNew: false,
      });
      await loadServers();
      onServersChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث حالة السيرفر.');
    }
  };

  const handleResetHealth = async (srv: ServerRecord) => {
    setError(null);
    try {
      await resetServerHealth(srv.id);
      await loadServers();
      onServersChanged?.();
      setFeedback(`تم تصفير عدادات الأعطال وفك الحظر عن ${srv.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إعادة تعيين السيرفر.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            مصادر السيرفرات وحسابات IPTV
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            إضافة السيرفرات عبر بيانات Xtream القياسية (Host + Username + Password)،
            مزامنة القنوات والمكتبة، أو لصق استجابة API محلياً.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowImportServersModal(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileUp className="w-4 h-4 text-blue-700" />
            <span>استيراد مجموعة سيرفرات / حسابات IPTV دفعة واحدة</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setIsNewServer(true);
              setEditingServer({
                id: `srv_${Date.now().toString(36)}`,
                name: '',
                baseUrl: '',
                m3uUrl: '',
                username: '',
                password: '',
                type: 'xtream',
                priority: servers.length + 1,
                isActive: true,
              });
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>إضافة سيرفر</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800 flex flex-wrap items-center justify-between gap-3">
          <span>{error}</span>
          <div className="flex items-center gap-3 shrink-0">
            {failedServer && (
              <button
                type="button"
                onClick={() => openManualModal(failedServer)}
                className="px-3 py-1.5 text-xs font-semibold bg-white border border-red-300 text-red-800 hover:bg-red-100 rounded-md cursor-pointer"
              >
                فتح رابط API ولصق الاستجابة
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setError(null);
                setFailedServer(null);
              }}
              className="text-xs font-medium text-red-700 underline cursor-pointer"
            >
              إخفاء
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800 flex items-center justify-between gap-4">
          <span>{feedback}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium text-emerald-700 underline cursor-pointer shrink-0"
          >
            إغلاق
          </button>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : servers.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-700">
              لا توجد سيرفرات مضافة في قاعدة البيانات حتى الآن.
            </p>
            <p className="text-xs text-slate-500">
              استخدم «إضافة سيرفر» لإدخال Host + Username + Password أو «استيراد
              مجموعة سيرفرات / حسابات IPTV دفعة واحدة».
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">الأولوية</th>
                  <th className="py-3 px-4">السيرفر والعنوان</th>
                  <th className="py-3 px-4">النوع وبيانات الدخول</th>
                  <th className="py-3 px-4">الحالة والمزامنة</th>
                  <th className="py-3 px-4">الأعطال</th>
                  <th className="py-3 px-4">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {servers.map((srv) => {
                  const revealed = Boolean(showSecrets[srv.id]);
                  const isTempDisabled =
                    srv.tempDisabledUntil &&
                    Date.parse(srv.tempDisabledUntil) > Date.now();
                  return (
                    <tr key={srv.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-4 font-mono tabular-nums font-semibold text-slate-900">
                        <div className="inline-flex items-center gap-1">
                          <span>#{srv.priority}</span>
                          <button
                            type="button"
                            onClick={() => handleAdjustPriority(srv, -1)}
                            aria-label={`رفع أولوية ${srv.name}`}
                            className="p-0.5 text-slate-400 hover:text-blue-700 cursor-pointer"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAdjustPriority(srv, 1)}
                            aria-label={`خفض أولوية ${srv.name}`}
                            className="p-0.5 text-slate-400 hover:text-blue-700 cursor-pointer"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-slate-900">
                          {srv.name}
                        </div>
                        <div
                          dir="ltr"
                          className="font-mono text-xs text-slate-500 truncate max-w-xs"
                        >
                          {srv.baseUrl}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-slate-800">
                            {srv.type.toUpperCase()}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span dir="ltr" className="font-mono">
                            {revealed ? srv.username : '••••••'} /{' '}
                            {revealed ? srv.password : '••••••'}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setShowSecrets((prev) => ({
                                ...prev,
                                [srv.id]: !prev[srv.id],
                              }))
                            }
                            aria-label={
                              revealed ? 'إخفاء بيانات الدخول' : 'إظهار بيانات الدخول'
                            }
                            className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                          >
                            {revealed ? (
                              <EyeOff className="w-3.5 h-3.5" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-xs">
                        <div className="flex items-center gap-1.5 font-medium">
                          {srv.isActive && !isTempDisabled ? (
                            <>
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                              <span className="text-emerald-700">مفعّل</span>
                            </>
                          ) : (
                            <>
                              <XCircle className="w-4 h-4 text-red-600 shrink-0" />
                              <span className="text-red-700">
                                {isTempDisabled ? 'حظر مؤقت' : 'معطّل'}
                              </span>
                            </>
                          )}
                          <span className="text-slate-400" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-slate-600 tabular-nums">
                            {srv.channelCount ?? 0} مباشر
                            {(srv.vodCount ?? 0) > 0 ? ` · ${srv.vodCount} VOD` : ''}
                            {(srv.seriesCount ?? 0) > 0 ? ` · ${srv.seriesCount} مسلسل` : ''}
                          </span>
                        </div>
                        {srv.lastError && (
                          <div className="text-xs text-red-600 mt-0.5 truncate max-w-xs">
                            {srv.lastError}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-xs text-slate-700">
                        {srv.failCount}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={syncingId === srv.id}
                            onClick={() => handleSyncNow(srv)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white rounded-md whitespace-nowrap cursor-pointer"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${
                                syncingId === srv.id ? 'animate-spin' : ''
                              }`}
                            />
                            <span>
                              {syncingId === srv.id ? 'جاري المزامنة' : 'مزامنة الآن'}
                            </span>
                          </button>

                          <button
                            type="button"
                            disabled={syncingId === srv.id}
                            onClick={() => handleBrowserSync(srv)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-md whitespace-nowrap cursor-pointer"
                          >
                            <Globe className="w-3.5 h-3.5" />
                            <span>من المتصفح</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => openManualModal(srv)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-md whitespace-nowrap cursor-pointer"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span>API / لصق</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setIsNewServer(false);
                              setEditingServer(srv);
                            }}
                            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md whitespace-nowrap cursor-pointer"
                          >
                            تعديل
                          </button>

                          <button
                            type="button"
                            onClick={() => handleToggleActive(srv)}
                            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md whitespace-nowrap cursor-pointer"
                          >
                            {srv.isActive ? 'تعطيل' : 'تفعيل'}
                          </button>

                          {(srv.failCount > 0 || isTempDisabled) && (
                            <button
                              type="button"
                              onClick={() => handleResetHealth(srv)}
                              aria-label={`فك الحظر وتصفير أعطال ${srv.name}`}
                              className="p-1.5 text-amber-700 hover:bg-amber-50 rounded-md cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {confirmDeleteServerId === srv.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleDelete(srv)}
                                className="px-2 py-1 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded cursor-pointer whitespace-nowrap"
                              >
                                تأكيد مسح السيرفر بالكامل
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteServerId(null)}
                                className="px-2 py-1 text-xs bg-white border border-slate-200 text-slate-700 rounded cursor-pointer"
                              >
                                إلغاء
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteServerId(srv.id)}
                              aria-label={`مسح ${srv.name} بالكامل`}
                              className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Server Modal (IPTV Standard Credentials) */}
      {editingServer && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg p-6 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-bold text-slate-900">
                {isNewServer ? 'إضافة سيرفر IPTV جديد' : 'تعديل بيانات السيرفر'}
              </h3>
              {isNewServer && (
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-lg text-slate-700 cursor-pointer">
                  <Upload className="w-3.5 h-3.5 text-blue-700" />
                  <span>رفع ملف دخول</span>
                  <input
                    type="file"
                    accept=".txt,.csv,.json,.m3u,.conf,.list,text/*"
                    onChange={handleFillSingleFromCredentialFile}
                    className="hidden"
                  />
                </label>
              )}
            </div>

            <form onSubmit={handleSaveForm} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Host / Base URL
                </label>
                <input
                  type="text"
                  dir="ltr"
                  required
                  placeholder="http://vipxtv.net:80"
                  value={editingServer.baseUrl || ''}
                  onChange={(e) =>
                    setEditingServer({ ...editingServer, baseUrl: e.target.value })
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Username
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    required
                    placeholder="sabry01006507630"
                    value={editingServer.username || ''}
                    onChange={(e) =>
                      setEditingServer({
                        ...editingServer,
                        username: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Password
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    required
                    placeholder="sabry010023143"
                    value={editingServer.password || ''}
                    onChange={(e) =>
                      setEditingServer({
                        ...editingServer,
                        password: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  اسم السيرفر (اختياري)
                </label>
                <input
                  type="text"
                  placeholder="اتركه فارغاً للتسمية التلقائية (مثل: سيرفر 1)"
                  value={editingServer.name || ''}
                  onChange={(e) =>
                    setEditingServer({ ...editingServer, name: e.target.value })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    نوع الاتصال
                  </label>
                  <select
                    value={editingServer.type || 'xtream'}
                    onChange={(e) =>
                      setEditingServer({
                        ...editingServer,
                        type: e.target.value as ServerType,
                      })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="xtream">Xtream API (Host + User + Pass)</option>
                    <option value="m3u">M3U Plus</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    الأولوية (1 = الأعلى)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    required
                    value={editingServer.priority ?? 1}
                    onChange={(e) =>
                      setEditingServer({
                        ...editingServer,
                        priority: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  رابط M3U Plus المباشر (اختياري)
                </label>
                <input
                  type="url"
                  dir="ltr"
                  placeholder="http://vipxtv.net:80/get.php?username=...&password=..."
                  value={editingServer.m3uUrl || ''}
                  onChange={(e) =>
                    setEditingServer({ ...editingServer, m3uUrl: e.target.value })
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingServer(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={savingForm}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
                >
                  {savingForm ? 'جاري الحفظ...' : 'حفظ السيرفر'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Per-server API Links + Local JSON / M3U / VOD Paste Modal */}
      {manualServer && manualEndpoints && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl p-6 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  استجابة API / محتوى M3U — {manualServer.name}
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  عند حظر المتصفح للاتصال المباشر (Mixed Content HTTPS إلى HTTP أو
                  CORS أو صفحة HTML)، افتح رابط API في نافذة جديدة وانسخ النص ثم
                  الصقه أدناه ليُحلل محلياً ويُحفظ فوراً دون الاعتماد على Firebase.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setManualServer(null)}
                className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer shrink-0"
              >
                إغلاق
              </button>
            </div>

            {/* Generated Xtream API & M3U Endpoints */}
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
              <div className="text-xs font-semibold text-slate-800">
                روابط API القياسية لهذا السيرفر (فتح في نافذة جديدة)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {[
                  {
                    key: 'live',
                    label: 'القنوات المباشرة (get_live_streams)',
                    url: manualEndpoints.liveStreamsUrl,
                  },
                  {
                    key: 'cats',
                    label: 'التصنيفات (get_live_categories)',
                    url: manualEndpoints.liveCategoriesUrl,
                  },
                  {
                    key: 'vod',
                    label: 'مكتبة الأفلام (get_vod_streams)',
                    url: manualEndpoints.vodStreamsUrl,
                  },
                  {
                    key: 'series',
                    label: 'المسلسلات (get_series)',
                    url: manualEndpoints.seriesUrl,
                  },
                  {
                    key: 'series_cats',
                    label: 'تصنيفات المسلسلات (get_series_categories)',
                    url: manualEndpoints.seriesCategoriesUrl,
                  },
                  {
                    key: 'm3u',
                    label: 'ملف M3U Plus (get.php)',
                    url: manualEndpoints.m3uUrl,
                  },
                ].map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center justify-between gap-2 p-2 bg-white border border-slate-200 rounded-lg text-xs"
                  >
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 font-medium text-blue-700 hover:underline truncate"
                    >
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">فتح رابط API في نافذة جديدة · {item.label}</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => copyApiUrl(item.key, item.url)}
                      aria-label={`نسخ ${item.label}`}
                      className="p-1 text-slate-500 hover:text-slate-900 shrink-0 cursor-pointer"
                    >
                      {copiedApiKey === item.key ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {manualError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
                {manualError}
              </div>
            )}

            <form onSubmit={handleManualImport} className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {(
                    [
                      { id: 'auto', label: 'اكتشاف تلقائي' },
                      { id: 'live', label: 'قنوات مباشرة (Live / M3U)' },
                      { id: 'vod', label: 'أفلام (VOD)' },
                      { id: 'series', label: 'مسلسلات (Series)' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setManualMode(opt.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                        manualMode === opt.id
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-lg text-slate-700 cursor-pointer">
                  <Upload className="w-3.5 h-3.5 text-blue-700" />
                  <span>
                    {manualFileName
                      ? manualFileName
                      : 'رفع ملف (.json / .m3u / .txt)'}
                  </span>
                  <input
                    type="file"
                    accept=".m3u,.m3u8,.txt,.json,.csv,.list,text/*"
                    onChange={handleManualFileSelect}
                    className="hidden"
                  />
                </label>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  لصق استجابة JSON أو محتوى M3U لهذا السيرفر
                </label>
                <textarea
                  rows={8}
                  dir="ltr"
                  required
                  placeholder={`[{"stream_id":101,"name":"beIN Sports 1 4K","category_id":"1","stream_icon":"..."}]\n\nأو محتوى #EXTM3U الكامل`}
                  value={manualText}
                  onChange={(e) => setManualText(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  استجابة التصنيفات JSON (اختياري — لربط category_id باسم التصنيف)
                </label>
                <textarea
                  rows={2}
                  dir="ltr"
                  placeholder='[{"category_id":"1","category_name":"Bein Sports"}]'
                  value={manualCatsText}
                  onChange={(e) => setManualCatsText(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setManualServer(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={importingManual}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {importingManual
                    ? 'جاري التحليل والحفظ...'
                    : 'تحليل وحفظ محلياً (مجهز لقمر سات)'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showImportServersModal && (
        <ServerImportModal
          existingServerCount={servers.length}
          onClose={() => setShowImportServersModal(false)}
          onImportServers={handleBulkImportServers}
          onImportPlaylistFileAsServer={handleImportPlaylistAsServer}
        />
      )}
    </div>
  );
};
