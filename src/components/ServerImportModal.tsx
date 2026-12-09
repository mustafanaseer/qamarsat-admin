import React, { useMemo, useState } from 'react';
import { FileUp, Link2, ListPlus, Server, Upload } from 'lucide-react';
import { parseChannelsAuto } from '../domain/playlistParser';
import {
  type ParsedServerInput,
  parseServerFromUrl,
  parseServersFromText,
} from '../domain/serverImportParser';
import type { ParsedPlaylistItem } from '../domain/types';

interface ServerImportModalProps {
  existingServerCount: number;
  onClose: () => void;
  onImportServers: (servers: ParsedServerInput[]) => Promise<void>;
  onImportPlaylistFileAsServer: (params: {
    server: ParsedServerInput;
    items: ParsedPlaylistItem[];
  }) => Promise<void>;
}

export const ServerImportModal: React.FC<ServerImportModalProps> = ({
  existingServerCount,
  onClose,
  onImportServers,
  onImportPlaylistFileAsServer,
}) => {
  const [mode, setMode] = useState<'text' | 'file' | 'url'>('text');
  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState('');
  const [singleUrl, setSingleUrl] = useState('');
  const [singleName, setSingleName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const detectedPlaylistItems = useMemo(() => {
    if (mode === 'url') return [];
    const trimmed = rawText.trim();
    if (!trimmed) return [];
    if (/#EXTINF:/i.test(trimmed) || /#EXTM3U/i.test(trimmed)) {
      return parseChannelsAuto(trimmed);
    }
    return [];
  }, [mode, rawText]);

  const detectedServers = useMemo(() => {
    if (mode === 'url') {
      const parsed = parseServerFromUrl(singleUrl, {
        name: singleName.trim() || undefined,
        priority: existingServerCount + 1,
      });
      return parsed ? [parsed] : [];
    }
    if (detectedPlaylistItems.length > 0) return [];
    return parseServersFromText(rawText, existingServerCount + 1);
  }, [
    mode,
    rawText,
    singleUrl,
    singleName,
    existingServerCount,
    detectedPlaylistItems.length,
  ]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setFileName(file.name);
    try {
      const text = await file.text();
      setRawText(text);
    } catch {
      setError('تعذر قراءة الملف المحدد.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (detectedPlaylistItems.length > 0) {
        const label =
          fileName.replace(/\.[^.]+$/, '') ||
          `ملف قوائم ${existingServerCount + 1}`;
        const serverId = `srv_file_${Date.now().toString(36)}`;
        await onImportPlaylistFileAsServer({
          server: {
            id: serverId,
            name: label,
            baseUrl: 'http://local-playlist.import',
            username: 'local_file',
            password: 'imported',
            type: 'm3u',
            priority: existingServerCount + 1,
          },
          items: detectedPlaylistItems,
        });
        onClose();
        return;
      }

      if (detectedServers.length === 0) {
        throw new Error(
          'لم يتم التعرف على أي حساب IPTV في النص أو الملف. تأكد من كتابة Host و Username و Password أو لصق رابط كامل.'
        );
      }

      await onImportServers(detectedServers);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر استيراد السيرفرات.');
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
              استيراد مجموعة سيرفرات / حسابات IPTV دفعة واحدة
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              يمثل كل حساب مستنداً مستقلاً في قاعدة البيانات مع تفعيل تلقائي
              وأولوية متسلسلة. يدعم الصيغة المفصولة، الروابط الكاملة، صيغة
              الأسطر المتتالية، ورفع ملفات الدخول.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-xs text-slate-500 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            إغلاق
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setMode('text')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
              mode === 'text'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ListPlus className="w-3.5 h-3.5" />
            <span>لصق حسابات متعددة</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('file')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
              mode === 'file'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileUp className="w-3.5 h-3.5" />
            <span>رفع ملف تسجيل دخول</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('url')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
              mode === 'url'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>تفكيك رابط كامل</span>
          </button>
        </div>

        {error && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'text' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-medium text-slate-700">
                  الصق حسابات IPTV (كل سطر أو كتلة متتالية تمثل سيرفراً مستقلاً)
                </label>
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-md text-slate-700 cursor-pointer">
                  <Upload className="w-3.5 h-3.5 text-blue-700" />
                  <span>{fileName ? fileName : 'تحميل من ملف نصي'}</span>
                  <input
                    type="file"
                    accept=".txt,.m3u,.m3u8,.json,.csv,.list,.conf,text/*"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>
              </div>
              <textarea
                rows={8}
                dir="ltr"
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder={`1) الصيغة المفصولة:\nhttp://vipxtv.net:80 | sabry01006507630 | sabry010023143 | سيرفر 1\n\n2) الروابط الكاملة:\nhttp://host:8080/get.php?username=USER&password=PASS&type=m3u_plus\n\n3) صيغة الأسطر المتتالية:\nhttp://vipxtv.net:80\nusername=sabry01006507630\npassword=sabry010023143`}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
              />
            </div>
          )}

          {mode === 'file' && (
            <div className="space-y-3">
              <label className="flex flex-col items-center justify-center gap-2 p-6 border-2 border-dashed border-slate-300 hover:border-blue-600 rounded-xl bg-slate-50 cursor-pointer transition-colors">
                <Upload className="w-6 h-6 text-blue-700" />
                <span className="text-sm font-semibold text-slate-800">
                  {fileName
                    ? `تم اختيار: ${fileName}`
                    : 'اختر ملف تسجيل دخول أو قائمة قنوات'}
                </span>
                <span className="text-xs text-slate-500">
                  يدعم .txt, .csv, .json, .m3u, .m3u8, .conf, .list
                </span>
                <input
                  type="file"
                  accept=".txt,.m3u,.m3u8,.json,.csv,.list,.conf,text/*"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>

              {rawText && (
                <textarea
                  rows={6}
                  dir="ltr"
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                />
              )}
            </div>
          )}

          {mode === 'url' && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  اسم السيرفر (اختياري)
                </label>
                <input
                  type="text"
                  placeholder="اتركه فارغاً للتسمية التلقائية من النطاق"
                  value={singleName}
                  onChange={(e) => setSingleName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  الرابط الكامل (get.php أو player_api.php)
                </label>
                <input
                  type="url"
                  dir="ltr"
                  required
                  placeholder="http://vipxtv.net:80/get.php?username=USER&password=PASS&type=m3u_plus"
                  value={singleUrl}
                  onChange={(e) => setSingleUrl(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>
            </div>
          )}

          {/* Live Preview */}
          {detectedPlaylistItems.length > 0 ? (
            <div className="p-3.5 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900 space-y-1">
              <div className="font-bold">
                تم اكتشاف قائمة قنوات M3U مباشرة ({detectedPlaylistItems.length} قناة)
              </div>
              <div>
                سيتم إنشاء سيرفر مستقل مرتبط بهذا الملف وحفظ القنوات على دفعات
                منظمة (400 عملية/دفعة).
              </div>
            </div>
          ) : detectedServers.length > 0 ? (
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
              <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <Server className="w-4 h-4 text-blue-700" />
                <span className="tabular-nums">
                  معاينة الحسابات المكتشفة ({detectedServers.length})
                </span>
              </div>
              <div className="max-h-44 overflow-y-auto divide-y divide-slate-200 text-xs">
                {detectedServers.map((s) => (
                  <div
                    key={s.id}
                    className="py-1.5 flex items-center justify-between gap-3"
                  >
                    <span className="font-semibold text-slate-900 truncate">
                      #{s.priority} · {s.name}
                    </span>
                    <span dir="ltr" className="font-mono text-slate-600 truncate">
                      {s.type.toUpperCase()} · {s.baseUrl} · {s.username}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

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
              {busy
                ? 'جاري الاستيراد...'
                : detectedPlaylistItems.length > 0
                  ? `إنشاء سيرفر واستيراد ${detectedPlaylistItems.length} قناة`
                  : `حفظ السيرفرات (${detectedServers.length})`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
