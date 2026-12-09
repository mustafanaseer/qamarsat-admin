import React, { useMemo, useState } from 'react';
import { FileUp, Layers, ListPlus, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import {
  detectQuality,
  normalizeChannelName,
  slugifyChannelKey,
} from '../domain/channelNormalizer';
import { parseChannelsAuto } from '../domain/playlistParser';
import type {
  ParsedPlaylistItem,
  ServerRecord,
  StreamQuality,
} from '../domain/types';

interface ChannelImportModalProps {
  servers: ServerRecord[];
  onClose: () => void;
  onSaveSingleChannelMultiLinks: (params: {
    name: string;
    category: string;
    logoUrl: string;
    links: Array<{
      serverId: string;
      serverName?: string;
      streamUrl: string;
      quality: StreamQuality;
    }>;
  }) => Promise<void>;
  onBulkImportToServer: (params: {
    server: ServerRecord;
    items: ParsedPlaylistItem[];
  }) => Promise<void>;
  onImportQuickSamplePack: () => Promise<void>;
}

export const ChannelImportModal: React.FC<ChannelImportModalProps> = ({
  servers,
  onClose,
  onSaveSingleChannelMultiLinks,
  onBulkImportToServer,
  onImportQuickSamplePack,
}) => {
  const [mode, setMode] = useState<'single' | 'file' | 'bulk' | 'sample'>('single');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Single channel + multiple server links
  const [name, setName] = useState('');
  const [category, setCategory] = useState('رياضة');
  const [logoUrl, setLogoUrl] = useState('');
  const [links, setLinks] = useState<
    Array<{ serverId: string; streamUrl: string; quality: StreamQuality }>
  >([
    {
      serverId: servers[0]?.id || '',
      streamUrl: '',
      quality: 'FHD',
    },
  ]);

  // File / Bulk modes
  const [targetServerId, setTargetServerId] = useState(servers[0]?.id || '');
  const [bulkText, setBulkText] = useState('');
  const [fileName, setFileName] = useState('');
  const [defaultCat, setDefaultCat] = useState('عام');

  const targetServer = useMemo(
    () => servers.find((s) => s.id === targetServerId) || servers[0] || null,
    [servers, targetServerId]
  );

  const parsedBulkItems = useMemo(() => {
    if (mode !== 'file' && mode !== 'bulk') return [];
    return parseChannelsAuto(bulkText, {
      baseUrl: targetServer?.baseUrl,
      username: targetServer?.username,
      password: targetServer?.password,
      defaultCategory: defaultCat,
    });
  }, [mode, bulkText, targetServer, defaultCat]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setFileName(file.name);
    try {
      const content = await file.text();
      setBulkText(content);
    } catch {
      setError('تعذر قراءة الملف المحدد.');
    }
  };

  const handleSingleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (!normalizeChannelName(name)) {
        throw new Error('اسم القناة غير صالح.');
      }
      const validLinks = links
        .filter((l) => l.serverId && l.streamUrl.trim())
        .map((l) => ({
          ...l,
          serverName: servers.find((s) => s.id === l.serverId)?.name || l.serverId,
        }));
      if (validLinks.length === 0) {
        throw new Error('أضف رابط بث واحد على الأقل مع اختيار السيرفر.');
      }
      await onSaveSingleChannelMultiLinks({
        name,
        category,
        logoUrl,
        links: validLinks,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ القناة.');
    } finally {
      setBusy(false);
    }
  };

  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (!targetServer) {
        throw new Error('يرجى إضافة سيرفر أولاً قبل استيراد مجموعة قنوات.');
      }
      if (parsedBulkItems.length === 0) {
        throw new Error('لم يتم اكتشاف قنوات صالحة داخل النص أو الملف.');
      }
      await onBulkImportToServer({
        server: targetServer,
        items: parsedBulkItems,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر استيراد القنوات.');
    } finally {
      setBusy(false);
    }
  };

  const handleSampleSubmit = async () => {
    setError(null);
    setBusy(true);
    try {
      await onImportQuickSamplePack();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إضافة الباقة التجريبية.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              إضافة قناة أو مجموعة قنوات
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              أضف قناة واحدة بعدة بدائل، أو ارفع ملف M3U/TXT/JSON، أو الصق قائمة
              قنوات دفعة واحدة.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
          >
            إغلاق
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setMode('single')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
              mode === 'single'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>قناة بعدة روابط</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('file')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
              mode === 'file'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileUp className="w-3.5 h-3.5" />
            <span>استيراد من ملف</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('bulk')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
              mode === 'bulk'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ListPlus className="w-3.5 h-3.5" />
            <span>لصق قائمة قنوات</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('sample')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
              mode === 'sample'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>باقة اختبار متعددة السيرفرات</span>
          </button>
        </div>

        {error && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
            {error}
          </div>
        )}

        {mode === 'single' && (
          <form onSubmit={handleSingleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  اسم القناة
                </label>
                <input
                  type="text"
                  required
                  placeholder="مثال: beIN Sports 1"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  التصنيف
                </label>
                <input
                  type="text"
                  required
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                رابط الشعار (اختياري)
              </label>
              <input
                type="url"
                dir="ltr"
                placeholder="https://example.com/logo.png"
                value={logoUrl}
                onChange={(e) => setLogoUrl(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
              />
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800">
                  روابط البث والبدائل لهذه القناة ({links.length})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setLinks([
                      ...links,
                      {
                        serverId: servers[0]?.id || '',
                        streamUrl: '',
                        quality: 'HD',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>إضافة رابط بديل آخر</span>
                </button>
              </div>

              {links.map((lnk, idx) => (
                <div
                  key={idx}
                  className="p-3 bg-slate-50 border border-slate-200 rounded-lg grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                >
                  <select
                    required
                    value={lnk.serverId}
                    onChange={(e) => {
                      const next = [...links];
                      next[idx] = { ...lnk, serverId: e.target.value };
                      setLinks(next);
                    }}
                    className="sm:col-span-4 px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                  >
                    {servers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>

                  <input
                    type="url"
                    dir="ltr"
                    required
                    placeholder="https://stream.example.com/live.m3u8"
                    value={lnk.streamUrl}
                    onChange={(e) => {
                      const next = [...links];
                      const val = e.target.value;
                      const detected = detectQuality(val);
                      next[idx] = {
                        ...lnk,
                        streamUrl: val,
                        quality: detected !== 'UNKNOWN' ? detected : lnk.quality,
                      };
                      setLinks(next);
                    }}
                    className="sm:col-span-5 px-2.5 py-2 text-xs font-mono border border-slate-200 rounded-lg bg-white"
                  />

                  <select
                    value={lnk.quality}
                    onChange={(e) => {
                      const next = [...links];
                      next[idx] = {
                        ...lnk,
                        quality: e.target.value as StreamQuality,
                      };
                      setLinks(next);
                    }}
                    className="sm:col-span-2 px-2 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="4K">4K</option>
                    <option value="FHD">FHD</option>
                    <option value="HD">HD</option>
                    <option value="SD">SD</option>
                  </select>

                  <button
                    type="button"
                    disabled={links.length <= 1}
                    onClick={() =>
                      setLinks(links.filter((_, i) => i !== idx))
                    }
                    aria-label="حذف الرابط"
                    className="sm:col-span-1 p-2 text-slate-400 hover:text-red-600 disabled:opacity-30 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4 mx-auto" />
                  </button>
                </div>
              ))}
            </div>

            {name.trim() && (
              <div className="text-xs text-slate-500">
                المعرف الموحد التلقائي:{' '}
                <span dir="ltr" className="font-mono text-slate-800">
                  {slugifyChannelKey(normalizeChannelName(name))}
                </span>
              </div>
            )}

            <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
              >
                {busy ? 'جاري الحفظ...' : 'حفظ القناة والروابط'}
              </button>
            </div>
          </form>
        )}

        {(mode === 'file' || mode === 'bulk') && (
          <form onSubmit={handleBulkSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  السيرفر المرتبط بهذه القنوات
                </label>
                <select
                  required
                  value={targetServer?.id || ''}
                  onChange={(e) => setTargetServerId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {servers.map((s) => (
                    <option key={s.id} value={s.id}>
                      #{s.priority} — {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  التصنيف الافتراضي (عند غيابه)
                </label>
                <input
                  type="text"
                  value={defaultCat}
                  onChange={(e) => setDefaultCat(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            {mode === 'file' && (
              <label className="flex flex-col items-center justify-center gap-2 p-6 border-2 border-dashed border-slate-300 hover:border-blue-600 rounded-xl bg-slate-50 cursor-pointer transition-colors">
                <Upload className="w-6 h-6 text-blue-700" />
                <span className="text-sm font-semibold text-slate-800">
                  {fileName
                    ? `تم تحميل: ${fileName}`
                    : 'اختر ملف قوائم قنوات (M3U / M3U8 / TXT / JSON / CSV)'}
                </span>
                <input
                  type="file"
                  accept=".m3u,.m3u8,.txt,.json,.csv,.list,text/*"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {mode === 'file'
                  ? 'معاينة وتعديل المحتوى المستورد'
                  : 'الصق القنوات بأي صيغة (M3U أو JSON أو سطور: الاسم | الرابط | التصنيف | الجودة)'}
              </label>
              <textarea
                rows={7}
                dir="ltr"
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                placeholder={`beIN Sports 1 4K | http://server.com/live/101.m3u8 | رياضة | 4K\nAl Jazeera HD | http://server.com/live/102.ts | أخبار | HD\n\nأو نص #EXTM3U كامل أو JSON`}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
              />
            </div>

            {parsedBulkItems.length > 0 && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900 font-medium">
                تم التعرف على {parsedBulkItems.length} قناة جاهزة للاستيراد والتوحيد
                (سيتم ربط القنوات المتطابقة تلقائياً عبر السيرفرات).
              </div>
            )}

            <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={busy || parsedBulkItems.length === 0}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
              >
                {busy
                  ? 'جاري الاستيراد...'
                  : `استيراد القنوات (${parsedBulkItems.length})`}
              </button>
            </div>
          </form>
        )}

        {mode === 'sample' && (
          <div className="space-y-4">
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2 text-xs text-slate-700 leading-relaxed">
              <div className="font-bold text-slate-900 text-sm">
                إدراج باقة اختبار متعددة السيرفرات (6 قنوات × عدة جودات)
              </div>
              <p>
                تضيف هذه الأداة قنوات موحدة تجريبية (beIN Sports 1, SSC Sports 1,
                Al Jazeera, MBC 1, AD Sports 1, National Geographic) موزعة عبر
                السيرفرات الموجودة بجودات 4K وFHD وHD لتجربة السيرفر المفضل
                وترتيب البدائل ومخرجات JSON فوراً.
              </p>
            </div>

            <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={busy || servers.length === 0}
                onClick={handleSampleSubmit}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
              >
                {busy ? 'جاري الإدراج...' : 'إدراج الباقة التجريبية الآن'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
