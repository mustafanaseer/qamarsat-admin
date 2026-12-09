import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import { resolvePlaybackCandidates } from '../domain/playbackResolver';
import type {
  ChannelRecord,
  ChannelStreamRecord,
  ParsedPlaylistItem,
  ServerRecord,
  StreamQuality,
} from '../domain/types';
import {
  createChannelWithMultipleStreams,
  listAllStreams,
  listChannels,
  recordFailoverReport,
  resetStreamHealth,
  seedQuickSampleChannels,
  updateChannelDetails,
  updateStreamScoreAndHealth,
} from '../services/channelService';
import {
  listServers,
  syncParsedItemsToFirestore,
} from '../services/serverService';
import { ChannelImportModal } from './ChannelImportModal';

export const ChannelsSection: React.FC = () => {
  const [channels, setChannels] = useState<ChannelRecord[]>([]);
  const [streams, setStreams] = useState<ChannelStreamRecord[]>([]);
  const [servers, setServers] = useState<ServerRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);

  // Channel Edit Form Modal
  const [editingChannel, setEditingChannel] = useState<ChannelRecord | null>(null);
  const [savingChannel, setSavingChannel] = useState(false);

  // Multi-mode channel / bulk import modal
  const [showAddModal, setShowAddModal] = useState(false);

  const sessionRef = useRef(0);

  const loadData = async () => {
    const reqId = ++sessionRef.current;
    setLoading(true);
    setError(null);
    try {
      const [chRows, stRows, srvRows] = await Promise.all([
        listChannels(250),
        listAllStreams(500),
        listServers(),
      ]);
      if (reqId !== sessionRef.current) return;
      setChannels(chRows);
      setStreams(stRows);
      setServers(srvRows);
      if (!selectedChannelId && chRows[0]) setSelectedChannelId(chRows[0].id);
    } catch (err) {
      if (reqId !== sessionRef.current) return;
      setError(err instanceof Error ? err.message : 'تعذر تحميل القنوات.');
    } finally {
      if (reqId === sessionRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const categories = useMemo(() => {
    const set = new Set<string>();
    channels.forEach((c) => {
      if (c.category) set.add(c.category);
    });
    return Array.from(set).sort();
  }, [channels]);

  const streamsByChannel = useMemo(() => {
    const map = new Map<string, ChannelStreamRecord[]>();
    for (const st of streams) {
      const list = map.get(st.channelId) || [];
      list.push(st);
      map.set(st.channelId, list);
    }
    return map;
  }, [streams]);

  const serverMap = useMemo(() => {
    const map = new Map<string, ServerRecord>();
    for (const s of servers) map.set(s.id, s);
    return map;
  }, [servers]);

  const filteredChannels = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return channels.filter((ch) => {
      if (selectedCategory !== 'ALL' && ch.category !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return (
        ch.name.toLowerCase().includes(q) ||
        ch.normalizedKey.toLowerCase().includes(q) ||
        ch.category.toLowerCase().includes(q)
      );
    });
  }, [channels, searchTerm, selectedCategory]);

  const selectedChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) || null,
    [channels, selectedChannelId]
  );

  const selectedChannelStreams = useMemo(() => {
    if (!selectedChannel) return [];
    return streamsByChannel.get(selectedChannel.id) || [];
  }, [selectedChannel, streamsByChannel]);

  const selectedManifest = useMemo(() => {
    if (!selectedChannel) return null;
    return resolvePlaybackCandidates({
      channel: selectedChannel,
      streams: selectedChannelStreams,
      servers,
    });
  }, [selectedChannel, selectedChannelStreams, servers]);

  const handleSaveChannelEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingChannel) return;
    setSavingChannel(true);
    setError(null);
    try {
      await updateChannelDetails({
        channelId: editingChannel.id,
        name: editingChannel.name,
        category: editingChannel.category,
        logoUrl: editingChannel.logoUrl,
        preferredServerId: editingChannel.preferredServerId,
        isActive: editingChannel.isActive,
      });
      setEditingChannel(null);
      await loadData();
      setFeedback('تم تحديث بيانات القناة والسيرفر المفضل.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ تعديل القناة.');
    } finally {
      setSavingChannel(false);
    }
  };

  const handleSaveSingleChannelMultiLinks = async (params: {
    name: string;
    category: string;
    logoUrl: string;
    links: Array<{ serverId: string; streamUrl: string; quality: StreamQuality }>;
  }) => {
    const channelId = await createChannelWithMultipleStreams(params);
    await loadData();
    setSelectedChannelId(channelId);
    setFeedback(
      `تمت إضافة القناة "${params.name}" مع ${params.links.length} رابط بث بنجاح.`
    );
  };

  const handleBulkImportToServer = async (params: {
    server: ServerRecord;
    items: ParsedPlaylistItem[];
  }) => {
    const res = await syncParsedItemsToFirestore({
      server: params.server,
      items: params.items,
      maxImport: 150,
    });
    await loadData();
    setFeedback(
      `تم استيراد ${res.streamsCount} رابط وتوحيدها تحت ${res.channelsCount} قناة في ${params.server.name}.`
    );
  };

  const handleImportQuickSamplePack = async () => {
    const count = await seedQuickSampleChannels(servers);
    await loadData();
    setFeedback(`تم إدراج باقة الاختبار (${count} روابط عبر السيرفرات) بنجاح.`);
  };

  const handleAdjustStreamScore = async (
    st: ChannelStreamRecord,
    delta: number
  ) => {
    setError(null);
    try {
      await updateStreamScoreAndHealth({
        streamId: st.id,
        priorityScore: st.priorityScore + delta,
        isHealthy: st.isHealthy,
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تعديل أولوية الرابط.');
    }
  };

  const handleSimulateFailover = async (st: ChannelStreamRecord) => {
    const srv = serverMap.get(st.serverId);
    if (!srv) return;
    setError(null);
    try {
      await recordFailoverReport({
        stream: st,
        server: srv,
        reason: 'بلاغ عطل من لوحة المراقبة (Timeout / Stream Error)',
      });
      await loadData();
      setFeedback('تم تسجيل بلاغ الفشل وتحديث نقاط الأولوية وترتيب البدائل.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل بلاغ الفشل.');
    }
  };

  const handleResetStream = async (st: ChannelStreamRecord) => {
    setError(null);
    try {
      await resetStreamHealth(st.id);
      await loadData();
      setFeedback('تم فك الحظر وإعادة تأهيل الرابط.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إعادة تأهيل الرابط.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            القنوات الموحدة وترتيب البدائل
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            ربط القنوات المتطابقة عبر السيرفرات، تحديد السيرفر المفضل لكل قناة،
            ومعاينة ترتيب المرشحين عند التشغيل.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowAddModal(true)}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>إضافة قناة / استيراد مجموعة قنوات</span>
        </button>
      </div>

      {error && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800">
          {error}
        </div>
      )}
      {feedback && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">
          {feedback}
        </div>
      )}

      {/* Search & Category Filter */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            aria-label="بحث عن قناة"
            placeholder="ابحث باسم القناة أو المفتاح الموحد..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pr-9 pl-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
          />
        </div>
        <select
          aria-label="تصفية حسب التصنيف"
          value={selectedCategory}
          onChange={(e) => setSelectedCategory(e.target.value)}
          className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white min-w-44"
        >
          <option value="ALL">جميع التصنيفات ({channels.length})</option>
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
      </div>

      {/* Main Split: Channels List + Candidate Order Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {loading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-11 bg-slate-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : filteredChannels.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-700">
                لا توجد قنوات مطابقة للبحث.
              </p>
              <p className="text-xs text-slate-500">
                قم بمزامنة أحد السيرفرات أو إضافة قناة يدوياً لتظهر هنا.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
              <table className="w-full text-right border-collapse">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="py-3 px-4">القناة</th>
                    <th className="py-3 px-4">التصنيف</th>
                    <th className="py-3 px-4">السيرفر المفضل</th>
                    <th className="py-3 px-4">الروابط</th>
                    <th className="py-3 px-4">تحرير</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredChannels.map((ch) => {
                    const chStreams = streamsByChannel.get(ch.id) || [];
                    const isSelected = ch.id === selectedChannelId;
                    const prefName = ch.preferredServerId
                      ? serverMap.get(ch.preferredServerId)?.name || ch.preferredServerId
                      : 'تلقائي حسب الأولوية';
                    return (
                      <tr
                        key={ch.id}
                        className={`transition-colors ${
                          isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50/80'
                        }`}
                      >
                        <td className="py-3 px-4">
                          <button
                            type="button"
                            onClick={() => setSelectedChannelId(ch.id)}
                            className="text-right w-full cursor-pointer"
                          >
                            <div className="font-semibold text-slate-900 flex items-center gap-2">
                              <span>{ch.name}</span>
                              {!ch.isActive && (
                                <span className="text-xs text-red-600 font-normal">
                                  (موقوفة)
                                </span>
                              )}
                            </div>
                            <div
                              dir="ltr"
                              className="text-xs font-mono text-slate-400 truncate max-w-52"
                            >
                              {ch.normalizedKey}
                            </div>
                          </button>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600">
                          {ch.category}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-700">
                          {prefName}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-xs font-semibold text-slate-900">
                          {chStreams.length}
                        </td>
                        <td className="py-3 px-4">
                          <button
                            type="button"
                            onClick={() => setEditingChannel(ch)}
                            aria-label={`تعديل ${ch.name}`}
                            className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded-md cursor-pointer"
                          >
                            <SlidersHorizontal className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Selected Channel Candidates & Failover Order */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          {!selectedChannel ? (
            <div className="py-12 text-center text-sm text-slate-500">
              اختر قناة من الجدول لعرض بدائلها وترتيب التشغيل التلقائي.
            </div>
          ) : (
            <>
              <div className="pb-4 border-b border-slate-100 flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {selectedChannel.name}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {selectedChannel.category} · {selectedChannelStreams.length}{' '}
                    روابط مرتبطة
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingChannel(selectedChannel)}
                  className="px-3 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 hover:bg-slate-100 text-slate-700 rounded-lg cursor-pointer"
                >
                  تعديل القناة
                </button>
              </div>

              <div>
                <h4 className="text-xs font-semibold text-slate-700 mb-2">
                  ترتيب المرشحين الفعلي للمشغّل (Playback Resolver)
                </h4>
                {selectedManifest && selectedManifest.candidates.length > 0 ? (
                  <div className="space-y-2">
                    {selectedManifest.candidates.map((cand, idx) => (
                      <div
                        key={cand.streamId}
                        className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-semibold text-slate-900">
                            <span className="font-mono tabular-nums text-blue-700 ml-1.5">
                              #{idx + 1}
                            </span>
                            {cand.serverName}
                          </div>
                          <div className="font-mono text-slate-700 tabular-nums">
                            {cand.quality} · نقاط {cand.priorityScore}
                          </div>
                        </div>
                        <div className="text-slate-500 flex items-center justify-between gap-2">
                          <span>{cand.tierLabel}</span>
                          <span dir="ltr" className="font-mono truncate max-w-44">
                            {cand.streamUrl}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3">
                    لا توجد روابط نشطة متاحة حالياً لهذه القناة.
                  </p>
                )}
              </div>

              <div className="pt-3 border-t border-slate-100 space-y-2.5">
                <h4 className="text-xs font-semibold text-slate-700">
                  التحكم اليدوي في روابط البث (إعادة الترتيب ومحاكاة الأعطال)
                </h4>
                {selectedChannelStreams.map((st) => {
                  const srvName =
                    serverMap.get(st.serverId)?.name || st.serverId;
                  const tempBlocked =
                    st.tempDisabledUntil &&
                    Date.parse(st.tempDisabledUntil) > Date.now();
                  return (
                    <div
                      key={st.id}
                      className="p-3 border border-slate-200 rounded-lg text-xs space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          {srvName} · {st.quality}
                        </span>
                        <span className="flex items-center gap-1 font-medium">
                          {st.isHealthy && !tempBlocked ? (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                              <span className="text-emerald-700">سليم</span>
                            </>
                          ) : (
                            <>
                              <XCircle className="w-3.5 h-3.5 text-red-600" />
                              <span className="text-red-700">معطّل مؤقتاً</span>
                            </>
                          )}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono tabular-nums text-slate-600">
                          النقاط: {st.priorityScore} · الأعطال: {st.failCount ?? 0}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleAdjustStreamScore(st, 10)}
                            aria-label="رفع أولوية الرابط"
                            className="p-1.5 border border-slate-200 rounded hover:bg-slate-50 cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5 text-slate-700" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAdjustStreamScore(st, -10)}
                            aria-label="خفض أولوية الرابط"
                            className="p-1.5 border border-slate-200 rounded hover:bg-slate-50 cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5 text-slate-700" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSimulateFailover(st)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs text-amber-800 bg-amber-50 hover:bg-amber-100 rounded cursor-pointer"
                          >
                            <AlertOctagon className="w-3 h-3" />
                            <span>تبليغ عطل</span>
                          </button>
                          {(!st.isHealthy || tempBlocked) && (
                            <button
                              type="button"
                              onClick={() => handleResetStream(st)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs text-blue-700 bg-blue-50 hover:bg-blue-100 rounded cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>فك الحظر</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Edit Channel Modal */}
      {editingChannel && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">
              تعديل إعدادات القناة
            </h3>
            <form onSubmit={handleSaveChannelEdit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  اسم القناة المعروض
                </label>
                <input
                  type="text"
                  required
                  value={editingChannel.name}
                  onChange={(e) =>
                    setEditingChannel({ ...editingChannel, name: e.target.value })
                  }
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
                  value={editingChannel.category}
                  onChange={(e) =>
                    setEditingChannel({
                      ...editingChannel,
                      category: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  رابط الشعار (Logo URL)
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={editingChannel.logoUrl}
                  onChange={(e) =>
                    setEditingChannel({
                      ...editingChannel,
                      logoUrl: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  السيرفر المفضل (Preferred Server)
                </label>
                <select
                  value={editingChannel.preferredServerId || ''}
                  onChange={(e) =>
                    setEditingChannel({
                      ...editingChannel,
                      preferredServerId: e.target.value || null,
                    })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  <option value="">تلقائي (حسب أولوية السيرفرات)</option>
                  {servers.map((s) => (
                    <option key={s.id} value={s.id}>
                      #{s.priority} — {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-center gap-2 text-sm text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editingChannel.isActive}
                  onChange={(e) =>
                    setEditingChannel({
                      ...editingChannel,
                      isActive: e.target.checked,
                    })
                  }
                />
                <span>القناة مفعّلة وظاهرة للمشغّل</span>
              </label>

              <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingChannel(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={savingChannel}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
                >
                  {savingChannel ? 'جاري الحفظ...' : 'حفظ التعديلات'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Multi-Mode Add / Bulk Import Channels Modal */}
      {showAddModal && (
        <ChannelImportModal
          servers={servers}
          onClose={() => setShowAddModal(false)}
          onSaveSingleChannelMultiLinks={handleSaveSingleChannelMultiLinks}
          onBulkImportToServer={handleBulkImportToServer}
          onImportQuickSamplePack={handleImportQuickSamplePack}
        />
      )}
    </div>
  );
};
