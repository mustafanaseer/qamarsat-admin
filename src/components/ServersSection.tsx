import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Database,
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
import { parseChannelsAuto } from '../domain/playlistParser';
import type { ParsedServerInput } from '../domain/serverImportParser';
import type { ParsedPlaylistItem, ServerRecord, ServerType } from '../domain/types';
import {
  deleteServer,
  fetchServerPlaylistFromBrowser,
  fetchServerPlaylistViaProxy,
  listServers,
  markServerSyncError,
  resetServerHealth,
  saveManyServers,
  saveServer,
  seedInitialServers,
  syncParsedItemsToFirestore,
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
  const [feedback, setFeedback] = useState<string | null>(null);
  const [showSecrets, setShowSecrets] = useState<Record<string, boolean>>({});
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);

  // Add/Edit modal state
  const [editingServer, setEditingServer] = useState<Partial<ServerRecord> | null>(
    null
  );
  const [isNewServer, setIsNewServer] = useState(true);
  const [savingForm, setSavingForm] = useState(false);

  // Manual M3U/JSON fallback import modal
  const [manualServer, setManualServer] = useState<ServerRecord | null>(null);
  const [manualText, setManualText] = useState('');
  const [manualFileName, setManualFileName] = useState('');
  const [importingManual, setImportingManual] = useState(false);

  // Multi-mode server import modal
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

  const handleSeedInitial = async () => {
    setSeeding(true);
    setError(null);
    setFeedback(null);
    try {
      await seedInitialServers();
      await loadServers();
      onServersChanged?.();
      setFeedback('تمت تهيئة المصادر الأولية الثلاثة بنجاح في Firestore.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تهيئة السيرفرات.');
    } finally {
      setSeeding(false);
    }
  };

  const handleSyncNow = async (srv: ServerRecord) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSyncingId(srv.id);
    setError(null);
    setFeedback(null);
    try {
      const { items, totalFound, truncated } = await fetchServerPlaylistViaProxy(
        srv,
        controller.signal
      );
      if (items.length === 0) {
        throw new Error(
          'لم يتم العثور على قنوات صالحة في استجابة السيرفر. يمكنك تجربة الاستيراد اليدوي.'
        );
      }
      const res = await syncParsedItemsToFirestore({
        server: srv,
        items,
        maxImport: 150,
      });
      await loadServers();
      onServersChanged?.();
      setFeedback(
        `تمت مزامنة ${res.streamsCount} رابط وتوحيدها تحت ${res.channelsCount} قناة من ${srv.name}${
          truncated ? ` (من أصل ${totalFound} قناة)` : ''
        }.`
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg =
        err instanceof Error
          ? err.message
          : 'فشلت المزامنة المباشرة. استخدم الاستيراد من ملف أو الجلب من المتصفح.';
      await markServerSyncError(srv.id, msg).catch(() => undefined);
      await loadServers();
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
    setFeedback(null);
    try {
      const items = await fetchServerPlaylistFromBrowser(srv, controller.signal);
      if (items.length === 0) {
        throw new Error('لم ترجع أي قنوات صالحة من المتصفح.');
      }
      const res = await syncParsedItemsToFirestore({
        server: srv,
        items,
        maxImport: 150,
      });
      await loadServers();
      onServersChanged?.();
      setFeedback(
        `تم جلب ${res.streamsCount} رابط مباشرة عبر المتصفح وتوحيدها تحت ${res.channelsCount} قناة.`
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      const msg =
        err instanceof Error
          ? err.message
          : 'تعذر الجلب من المتصفح (قد يمنع السيرفر CORS أو الحساب غير مفعل). استخدم رفع ملف M3U/TXT.';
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
    setManualFileName(file.name);
    try {
      const content = await file.text();
      setManualText(content);
    } catch {
      setError('تعذر قراءة الملف المختار.');
    }
  };

  const handleManualImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualServer) return;
    setImportingManual(true);
    setError(null);
    setFeedback(null);
    try {
      const trimmed = manualText.trim();
      if (!trimmed) {
        throw new Error('يرجى رفع ملف أو لصق محتوى M3U / JSON / سطور قنوات أولاً.');
      }

      const items = parseChannelsAuto(trimmed, {
        baseUrl: manualServer.baseUrl,
        username: manualServer.username,
        password: manualServer.password,
      });

      if (items.length === 0) {
        throw new Error('لم يتم التعرف على روابط بث صالحة داخل الملف أو النص.');
      }

      const res = await syncParsedItemsToFirestore({
        server: manualServer,
        items,
        maxImport: 150,
      });

      setManualServer(null);
      setManualText('');
      setManualFileName('');
      await loadServers();
      onServersChanged?.();
      setFeedback(
        `تم الاستيراد بنجاح: ${res.streamsCount} رابط في ${res.channelsCount} قناة.`
      );
    } catch (err) {
      setError(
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
        maxImport: 150,
      });
      await loadServers();
      onServersChanged?.();
      setFeedback(
        `تم إنشاء السيرفر "${created.name}" واستيراد ${res.streamsCount} رابط في ${res.channelsCount} قناة.`
      );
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
        `srv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      await saveServer({
        id: rawId,
        name: editingServer.name || '',
        baseUrl: editingServer.baseUrl || '',
        m3uUrl: editingServer.m3uUrl || '',
        username: editingServer.username || '',
        password: editingServer.password || '',
        type: (editingServer.type as ServerType) || 'm3u',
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
      await deleteServer(srv.id);
      await loadServers();
      onServersChanged?.();
      setFeedback(`تم حذف ${srv.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف السيرفر.');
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
            مصادر السيرفرات والمزامنة
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            ضبط أولويات السيرفرات، مزامنة القنوات تلقائياً عبر الخادم، أو
            استيراد قوائم M3U / JSON يدوياً.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={seeding}
            onClick={handleSeedInitial}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Database className="w-4 h-4 text-slate-600" />
            <span>
              {seeding ? 'جاري التهيئة...' : 'تهيئة المصادر الأولية (3 سيرفرات)'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowImportServersModal(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileUp className="w-4 h-4 text-blue-700" />
            <span>استيراد من ملف / نص (متعدد)</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setIsNewServer(true);
              setEditingServer({
                id: `srv_${Date.now()}`,
                name: '',
                baseUrl: 'http://',
                m3uUrl: '',
                username: '',
                password: '',
                type: 'm3u',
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
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800 flex items-center justify-between gap-4">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-xs font-medium text-red-700 underline cursor-pointer shrink-0"
          >
            إخفاء
          </button>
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
              اضغط على «تهيئة المصادر الأولية» لإضافة السيرفرات الثلاثة الجاهزة
              أو أضف سيرفراً جديداً.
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
                        #{srv.priority}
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
                            {srv.channelCount ?? 0} رابط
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
                            onClick={() => {
                              setManualServer(srv);
                              setManualText('');
                              setManualFileName('');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-md whitespace-nowrap cursor-pointer"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span>ملف / لصق</span>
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

                          <button
                            type="button"
                            onClick={() => handleDelete(srv)}
                            aria-label={`حذف ${srv.name}`}
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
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

      {/* Add / Edit Server Modal */}
      {editingServer && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">
              {isNewServer ? 'إضافة سيرفر جديد' : 'تعديل بيانات السيرفر'}
            </h3>
            <form onSubmit={handleSaveForm} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  اسم السيرفر
                </label>
                <input
                  type="text"
                  required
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
                    النوع
                  </label>
                  <select
                    value={editingServer.type || 'm3u'}
                    onChange={(e) =>
                      setEditingServer({
                        ...editingServer,
                        type: e.target.value as ServerType,
                      })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="m3u">M3U Plus</option>
                    <option value="xtream">Xtream Codes</option>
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
                  رابط السيرفر الأساسي (Base URL)
                </label>
                <input
                  type="url"
                  dir="ltr"
                  required
                  value={editingServer.baseUrl || ''}
                  onChange={(e) =>
                    setEditingServer({ ...editingServer, baseUrl: e.target.value })
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  رابط M3U Plus المباشر (اختياري)
                </label>
                <input
                  type="url"
                  dir="ltr"
                  value={editingServer.m3uUrl || ''}
                  onChange={(e) =>
                    setEditingServer({ ...editingServer, m3uUrl: e.target.value })
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    اسم المستخدم
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    required
                    value={editingServer.username || ''}
                    onChange={(e) =>
                      setEditingServer({
                        ...editingServer,
                        username: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    كلمة المرور
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    required
                    value={editingServer.password || ''}
                    onChange={(e) =>
                      setEditingServer({
                        ...editingServer,
                        password: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                  />
                </div>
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
                  {savingForm ? 'جاري الحفظ...' : 'حفظ البيانات'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manual M3U / JSON / File Import Modal */}
      {manualServer && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-xl p-6 space-y-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                استيراد قنوات من ملف أو نص — {manualServer.name}
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                اختر ملف M3U / M3U8 / TXT / JSON / CSV من جهازك أو الصق المحتوى
                مباشرة ليتم تطبيع القنوات وربطها بهذا السيرفر.
              </p>
            </div>
            <form onSubmit={handleManualImport} className="space-y-4">
              <label className="flex items-center justify-center gap-2 p-4 border-2 border-dashed border-slate-300 hover:border-blue-600 rounded-xl bg-slate-50 cursor-pointer transition-colors text-xs font-medium text-slate-700">
                <Upload className="w-4 h-4 text-blue-700" />
                <span>
                  {manualFileName
                    ? `الملف المختار: ${manualFileName}`
                    : 'رفع ملف من الجهاز (.m3u / .txt / .json / .csv)'}
                </span>
                <input
                  type="file"
                  accept=".m3u,.m3u8,.txt,.json,.csv,.list,text/*"
                  onChange={handleManualFileSelect}
                  className="hidden"
                />
              </label>

              <textarea
                rows={8}
                dir="ltr"
                required
                placeholder={`#EXTM3U\n#EXTINF:-1 group-title="Sports",AR: beIN Sports 1 4K\nhttp://example.com:80/live/user/pass/101.ts\n\nأو سطور: اسم القناة | رابط البث | التصنيف | الجودة`}
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
              />
              <div className="flex items-center justify-end gap-2.5">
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
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
                >
                  {importingManual ? 'جاري التحليل والربط...' : 'تحليل واستيراد القنوات'}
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
