import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Clapperboard,
  Copy,
  Film,
  Plus,
  Power,
  RotateCcw,
  Search,
  Server,
  SlidersHorizontal,
  Trash2,
  Tv,
  XCircle,
} from 'lucide-react';
import { resolvePlaybackCandidates } from '../domain/playbackResolver';
import type {
  ChannelRecord,
  ChannelStreamRecord,
  ParsedPlaylistItem,
  SeriesItemRecord,
  ServerRecord,
  StreamQuality,
  VodItemRecord,
} from '../domain/types';
import {
  createChannelWithMultipleStreams,
  deleteChannel,
  deleteSeriesItem,
  deleteServerChannelsAndVod,
  deleteStream,
  deleteVodItem,
  listAllStreams,
  listChannels,
  listSeriesItems,
  listVodItems,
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
  const [vodItems, setVodItems] = useState<VodItemRecord[]>([]);
  const [seriesItems, setSeriesItems] = useState<SeriesItemRecord[]>([]);
  const [servers, setServers] = useState<ServerRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Per-server isolation filter + view tab (Live vs VOD vs Series)
  const [selectedServerId, setSelectedServerId] = useState<string>('ALL');
  const [viewKind, setViewKind] = useState<'live' | 'vod' | 'series'>('live');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);

  // Inline confirms (never window.confirm)
  const [confirmDeleteServerId, setConfirmDeleteServerId] = useState<string | null>(
    null
  );
  const [confirmDeleteChannelId, setConfirmDeleteChannelId] = useState<
    string | null
  >(null);
  const [deletingServerChannels, setDeletingServerChannels] = useState(false);

  // Clipboard copy feedback
  const [copiedId, setCopiedId] = useState<string | null>(null);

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
      const [chRows, stRows, vodRows, serRows, srvRows] = await Promise.all([
        listChannels(15000),
        listAllStreams(30000),
        listVodItems(20000),
        listSeriesItems(20000),
        listServers(),
      ]);
      if (reqId !== sessionRef.current) return;
      setChannels(chRows);
      setStreams(stRows);
      setVodItems(vodRows);
      setSeriesItems(serRows);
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

  const serverMap = useMemo(() => {
    const map = new Map<string, ServerRecord>();
    for (const s of servers) map.set(s.id, s);
    return map;
  }, [servers]);

  // Streams scoped by selected server tab when isolated
  const scopedStreams = useMemo(() => {
    if (selectedServerId === 'ALL') return streams;
    return streams.filter((st) => st.serverId === selectedServerId);
  }, [streams, selectedServerId]);

  const scopedStreamsByChannel = useMemo(() => {
    const map = new Map<string, ChannelStreamRecord[]>();
    for (const st of scopedStreams) {
      const list = map.get(st.channelId) || [];
      list.push(st);
      map.set(st.channelId, list);
    }
    return map;
  }, [scopedStreams]);

  // Channels isolated by selected server tab
  const serverIsolatedChannels = useMemo(() => {
    if (selectedServerId === 'ALL') return channels;
    return channels.filter((ch) => scopedStreamsByChannel.has(ch.id));
  }, [channels, selectedServerId, scopedStreamsByChannel]);

  // Server-specific channel counts for tabs
  const serverChannelCounts = useMemo(() => {
    const counts = new Map<string, Set<string>>();
    for (const st of streams) {
      let set = counts.get(st.serverId);
      if (!set) {
        set = new Set<string>();
        counts.set(st.serverId, set);
      }
      set.add(st.channelId);
    }
    return counts;
  }, [streams]);

  const scopedVodItems = useMemo(() => {
    if (selectedServerId === 'ALL') return vodItems;
    return vodItems.filter((v) => v.serverId === selectedServerId);
  }, [vodItems, selectedServerId]);

  const scopedSeriesItems = useMemo(() => {
    if (selectedServerId === 'ALL') return seriesItems;
    return seriesItems.filter((s) => s.serverId === selectedServerId);
  }, [seriesItems, selectedServerId]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    if (viewKind === 'vod') {
      scopedVodItems.forEach((v) => {
        if (v.category) set.add(v.category);
      });
    } else if (viewKind === 'series') {
      scopedSeriesItems.forEach((s) => {
        if (s.category) set.add(s.category);
      });
    } else {
      serverIsolatedChannels.forEach((c) => {
        if (c.category) set.add(c.category);
      });
    }
    return Array.from(set).sort();
  }, [viewKind, serverIsolatedChannels, scopedVodItems, scopedSeriesItems]);

  // Keep category selection valid when switching servers
  useEffect(() => {
    if (selectedCategory !== 'ALL' && !categories.includes(selectedCategory)) {
      setSelectedCategory('ALL');
    }
  }, [categories, selectedCategory]);

  const filteredChannels = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return serverIsolatedChannels.filter((ch) => {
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
  }, [serverIsolatedChannels, searchTerm, selectedCategory]);

  const filteredVodItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return scopedVodItems.filter((v) => {
      if (selectedCategory !== 'ALL' && v.category !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return (
        v.name.toLowerCase().includes(q) ||
        v.category.toLowerCase().includes(q)
      );
    });
  }, [scopedVodItems, searchTerm, selectedCategory]);

  const filteredSeriesItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return scopedSeriesItems.filter((s) => {
      if (selectedCategory !== 'ALL' && s.category !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q)
      );
    });
  }, [scopedSeriesItems, searchTerm, selectedCategory]);

  // Automatically keep selected channel within filtered list when switching servers
  useEffect(() => {
    if (viewKind !== 'live') return;
    if (filteredChannels.length === 0) {
      setSelectedChannelId(null);
      return;
    }
    if (!selectedChannelId || !filteredChannels.some((c) => c.id === selectedChannelId)) {
      setSelectedChannelId(filteredChannels[0].id);
    }
  }, [filteredChannels, selectedChannelId, viewKind]);

  const selectedChannel = useMemo(
    () => serverIsolatedChannels.find((c) => c.id === selectedChannelId) || null,
    [serverIsolatedChannels, selectedChannelId]
  );

  const selectedChannelStreams = useMemo(() => {
    if (!selectedChannel) return [];
    return scopedStreamsByChannel.get(selectedChannel.id) || [];
  }, [selectedChannel, scopedStreamsByChannel]);

  const selectedManifest = useMemo(() => {
    if (!selectedChannel) return null;
    return resolvePlaybackCandidates({
      channel: selectedChannel,
      streams: selectedChannelStreams,
      servers,
    });
  }, [selectedChannel, selectedChannelStreams, servers]);

  const handleCopyStreamUrl = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleToggleChannelActive = async (ch: ChannelRecord) => {
    setError(null);
    try {
      await updateChannelDetails({
        channelId: ch.id,
        name: ch.name,
        category: ch.category,
        logoUrl: ch.logoUrl,
        preferredServerId: ch.preferredServerId,
        isActive: !ch.isActive,
      });
      await loadData();
      setFeedback(
        ch.isActive ? `تم إيقاف القناة "${ch.name}".` : `تم تفعيل القناة "${ch.name}".`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تغيير حالة القناة.');
    }
  };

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
    links: Array<{
      serverId: string;
      serverName?: string;
      streamUrl: string;
      quality: StreamQuality;
    }>;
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
    });
    await loadData();
    setSelectedServerId(params.server.id);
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

  const handleConfirmDeleteServerChannels = async (serverId: string) => {
    setDeletingServerChannels(true);
    setError(null);
    try {
      const res = await deleteServerChannelsAndVod(serverId);
      setConfirmDeleteServerId(null);
      await loadData();
      const srvName = serverMap.get(serverId)?.name || serverId;
      setFeedback(
        `تم حذف ${res.deletedStreams} رابط بث و ${res.deletedVod} فيلم VOD و ${res.deletedSeries} مسلسل (${res.deletedChannels} قناة يتيمة) من ${srvName} وتسجيلها في قائمة المحذوفات.`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'تعذر حذف قنوات السيرفر المحدد.'
      );
    } finally {
      setDeletingServerChannels(false);
    }
  };

  const handleDeleteSingleChannel = async (ch: ChannelRecord) => {
    setError(null);
    try {
      const scoped = selectedServerId !== 'ALL' ? selectedServerId : undefined;
      const res = await deleteChannel(ch.id, scoped);
      setConfirmDeleteChannelId(null);
      await loadData();
      setFeedback(
        res.deletedChannel
          ? `تم حذف القناة "${ch.name}" (${res.deletedStreams} رابط) وإضافتها إلى deletedItemIds في ملف قمر سات.`
          : `تم حذف رابط القناة "${ch.name}" من السيرفر المحدد وتسجيله في المحذوفات.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف القناة.');
    }
  };

  const handleDeleteSingleStream = async (st: ChannelStreamRecord) => {
    setError(null);
    try {
      await deleteStream(st.id);
      await loadData();
      setFeedback('تم حذف رابط البث وتسجيل معرّفه في المحذوفات.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف رابط البث.');
    }
  };

  const handleDeleteSingleVod = async (vod: VodItemRecord) => {
    setError(null);
    try {
      await deleteVodItem(vod.id);
      await loadData();
      setFeedback(`تم حذف "${vod.name}" وتسجيل معرّفه في المحذوفات.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف المادة.');
    }
  };

  const handleDeleteSingleSeries = async (ser: SeriesItemRecord) => {
    setError(null);
    try {
      await deleteSeriesItem(ser.id);
      await loadData();
      setFeedback(`تم حذف المسلسل "${ser.name}" وتسجيل معرّفه في المحذوفات.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف المسلسل.');
    }
  };

  const activeServerRecord =
    selectedServerId !== 'ALL' ? serverMap.get(selectedServerId) || null : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            القنوات والبدائل (معزولة حسب السيرفر)
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            عزل قنوات وتصنيفات كل سيرفر على حدة أو عرض الكل الموحد، مع إدارة
            البدائل ونسخ روابط البث كنص.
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

      {/* Per-Server Isolation Filter Tabs */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setSelectedServerId('ALL');
                setConfirmDeleteServerId(null);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                selectedServerId === 'ALL'
                  ? 'bg-blue-700 border-blue-700 text-white'
                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Server className="w-3.5 h-3.5" />
              <span>الكل ({channels.length})</span>
            </button>

            {servers.map((srv) => {
              const count = serverChannelCounts.get(srv.id)?.size ?? 0;
              const isActiveTab = selectedServerId === srv.id;
              return (
                <button
                  key={srv.id}
                  type="button"
                  onClick={() => {
                    setSelectedServerId(srv.id);
                    setConfirmDeleteServerId(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    isActiveTab
                      ? 'bg-blue-700 border-blue-700 text-white'
                      : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span>{srv.name}</span>
                  <span
                    className={`font-mono tabular-nums text-[11px] ${
                      isActiveTab ? 'text-blue-100' : 'text-slate-500'
                    }`}
                  >
                    ({count})
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Live vs VOD vs Series switcher */}
            <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setViewKind('live')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  viewKind === 'live'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Tv className="w-3.5 h-3.5" />
                <span className="tabular-nums">
                  مباشر ({serverIsolatedChannels.length})
                </span>
              </button>
              <button
                type="button"
                onClick={() => setViewKind('vod')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  viewKind === 'vod'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Film className="w-3.5 h-3.5" />
                <span className="tabular-nums">
                  أفلام VOD ({scopedVodItems.length})
                </span>
              </button>
              <button
                type="button"
                onClick={() => setViewKind('series')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  viewKind === 'series'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Clapperboard className="w-3.5 h-3.5" />
                <span className="tabular-nums">
                  مسلسلات ({scopedSeriesItems.length})
                </span>
              </button>
            </div>

            {activeServerRecord && (
              confirmDeleteServerId === activeServerRecord.id ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={deletingServerChannels}
                    onClick={() =>
                      handleConfirmDeleteServerChannels(activeServerRecord.id)
                    }
                    className="px-3 py-1.5 text-xs font-semibold bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white rounded-lg whitespace-nowrap cursor-pointer"
                  >
                    {deletingServerChannels
                      ? 'جاري الحذف...'
                      : `تأكيد حذف محتوى ${activeServerRecord.name}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteServerId(null)}
                    className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 text-slate-700 rounded-lg cursor-pointer"
                  >
                    إلغاء
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteServerId(activeServerRecord.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>حذف قنوات هذا السيرفر</span>
                </button>
              )
            )}
          </div>
        </div>

        {/* Search & Category Filter */}
        <div className="flex flex-col sm:flex-row gap-3 pt-2 border-t border-slate-100">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="بحث عن قناة أو فيلم أو مسلسل"
              placeholder={
                viewKind === 'vod'
                  ? 'ابحث في مكتبة الأفلام (VOD)...'
                  : viewKind === 'series'
                    ? 'ابحث في مكتبة المسلسلات (Series)...'
                    : 'ابحث باسم القناة أو المفتاح الموحد...'
              }
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pr-9 pl-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
            />
          </div>
          <select
            aria-label="تصفية حسب التصنيف"
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white min-w-48"
          >
            <option value="ALL">
              جميع التصنيفات (
              {viewKind === 'vod'
                ? scopedVodItems.length
                : viewKind === 'series'
                  ? scopedSeriesItems.length
                  : serverIsolatedChannels.length}
              )
            </option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800">
          {error}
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

      {viewKind === 'series' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {filteredSeriesItems.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-700">
                لا توجد مسلسلات محفوظة لهذا السيرفر حتى الآن.
              </p>
              <p className="text-xs text-slate-500">
                تتم مزامنة المسلسلات تلقائياً من حسابات Xtream أو عبر لصق استجابة
                get_series في نافذة السيرفر.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
              <table className="w-full text-right border-collapse">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="py-3 px-4">اسم المسلسل</th>
                    <th className="py-3 px-4">التصنيف</th>
                    <th className="py-3 px-4">السيرفر</th>
                    <th className="py-3 px-4">التقييم</th>
                    <th className="py-3 px-4">رابط الحلقات (نص)</th>
                    <th className="py-3 px-4">حذف</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredSeriesItems.map((ser) => (
                    <tr key={ser.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-semibold text-slate-900">
                        {ser.name}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        {ser.category}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700">
                        {serverMap.get(ser.serverId)?.name || ser.serverName}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums">
                        {ser.rating || '—'}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <span
                            dir="ltr"
                            className="font-mono text-xs text-slate-500 truncate max-w-xs"
                          >
                            {ser.infoUrl || `series_id=${ser.seriesId}`}
                          </span>
                          {ser.infoUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                handleCopyStreamUrl(ser.id, ser.infoUrl)
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-slate-100 hover:bg-slate-200 text-slate-800 rounded whitespace-nowrap cursor-pointer shrink-0"
                            >
                              {copiedId === ser.id ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-600" />
                                  <span>تم النسخ</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>نسخ الرابط</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => handleDeleteSingleSeries(ser)}
                          aria-label={`حذف مسلسل ${ser.name}`}
                          className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : viewKind === 'vod' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {filteredVodItems.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-700">
                لا توجد مواد VOD محفوظة لهذا السيرفر حتى الآن.
              </p>
              <p className="text-xs text-slate-500">
                تتم مزامنة مكتبة الأفلام تلقائياً من حسابات Xtream أو عبر لصق
                استجابة get_vod_streams في نافذة السيرفر.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
              <table className="w-full text-right border-collapse">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="py-3 px-4">العنوان</th>
                    <th className="py-3 px-4">التصنيف</th>
                    <th className="py-3 px-4">السيرفر</th>
                    <th className="py-3 px-4">الصيغة</th>
                    <th className="py-3 px-4">رابط البث (نص)</th>
                    <th className="py-3 px-4">حذف</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredVodItems.map((vod) => (
                    <tr key={vod.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-semibold text-slate-900">
                        {vod.name}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        {vod.category}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700">
                        {serverMap.get(vod.serverId)?.name || vod.serverName}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs uppercase text-slate-700">
                        {vod.containerExtension}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <span
                            dir="ltr"
                            className="font-mono text-xs text-slate-500 truncate max-w-xs"
                          >
                            {vod.streamUrl}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyStreamUrl(vod.id, vod.streamUrl)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-slate-100 hover:bg-slate-200 text-slate-800 rounded whitespace-nowrap cursor-pointer shrink-0"
                          >
                            {copiedId === vod.id ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-600" />
                                <span>تم النسخ</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>نسخ الرابط</span>
                              </>
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => handleDeleteSingleVod(vod)}
                          aria-label={`حذف ${vod.name}`}
                          className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        /* Main Split: Channels List + Candidate Order Inspector (NO video players) */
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
                  لا توجد قنوات مطابقة للفلترة الحالية.
                </p>
                <p className="text-xs text-slate-500">
                  قم بمزامنة السيرفر أو لصق استجابة JSON/M3U لتظهر قنواته هنا.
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
                      <th className="py-3 px-4">الإجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filteredChannels.map((ch) => {
                      const chStreams = scopedStreamsByChannel.get(ch.id) || [];
                      const isSelected = ch.id === selectedChannelId;
                      const prefName = ch.preferredServerId
                        ? serverMap.get(ch.preferredServerId)?.name ||
                          ch.preferredServerId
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
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleToggleChannelActive(ch)}
                                aria-label={
                                  ch.isActive
                                    ? `إيقاف ${ch.name}`
                                    : `تفعيل ${ch.name}`
                                }
                                className={`p-1.5 rounded-md cursor-pointer ${
                                  ch.isActive
                                    ? 'text-emerald-700 hover:bg-emerald-50'
                                    : 'text-slate-400 hover:bg-slate-100'
                                }`}
                              >
                                <Power className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingChannel(ch)}
                                aria-label={`تعديل ${ch.name}`}
                                className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded-md cursor-pointer"
                              >
                                <SlidersHorizontal className="w-4 h-4" />
                              </button>
                              {confirmDeleteChannelId === ch.id ? (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteSingleChannel(ch)}
                                  className="px-2 py-1 text-[11px] font-semibold bg-red-600 hover:bg-red-700 text-white rounded cursor-pointer whitespace-nowrap"
                                >
                                  تأكيد حذف القناة
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteChannelId(ch.id)}
                                  aria-label={`حذف قناة ${ch.name}`}
                                  className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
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

          {/* Selected Channel Candidates & Failover Order */}
          <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            {!selectedChannel ? (
              <div className="py-12 text-center text-sm text-slate-500">
                اختر قناة من الجدول لعرض بدائلها وترتيب التشغيل التلقائي ونسخ روابطها.
              </div>
            ) : (
              <>
                <div className="pb-4 border-b border-slate-100 flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      {selectedChannel.name}
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {selectedChannel.category} ·{' '}
                      <span className="tabular-nums">
                        {selectedChannelStreams.length}
                      </span>{' '}
                      روابط مرتبطة
                      {activeServerRecord ? ` في ${activeServerRecord.name}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleToggleChannelActive(selectedChannel)}
                      className={`px-3 py-1.5 text-xs font-medium border rounded-lg cursor-pointer ${
                        selectedChannel.isActive
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                          : 'bg-red-50 border-red-200 text-red-800 hover:bg-red-100'
                      }`}
                    >
                      {selectedChannel.isActive ? 'مفعّلة (إيقاف)' : 'معطّلة (تفعيل)'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingChannel(selectedChannel)}
                      className="px-3 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 hover:bg-slate-100 text-slate-700 rounded-lg cursor-pointer"
                    >
                      تعديل
                    </button>
                    {confirmDeleteChannelId === selectedChannel.id ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            handleDeleteSingleChannel(selectedChannel)
                          }
                          className="px-2.5 py-1.5 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg cursor-pointer"
                        >
                          تأكيد حذف القناة
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteChannelId(null)}
                          className="px-2 py-1.5 text-xs bg-white border border-slate-200 text-slate-600 rounded-lg cursor-pointer"
                        >
                          إلغاء
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteChannelId(selectedChannel.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>حذف القناة</span>
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <h4 className="text-xs font-semibold text-slate-700 mb-2">
                    ترتيب المرشحين للتشغيل (Playback Resolver)
                  </h4>
                  {selectedManifest && selectedManifest.candidates.length > 0 ? (
                    <div className="space-y-2">
                      {selectedManifest.candidates.map((cand, idx) => (
                        <div
                          key={cand.streamId}
                          className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-1.5"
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
                            <button
                              type="button"
                              onClick={() =>
                                handleCopyStreamUrl(
                                  `cand_${cand.streamId}`,
                                  cand.streamUrl
                                )
                              }
                              className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 rounded cursor-pointer shrink-0"
                            >
                              {copiedId === `cand_${cand.streamId}` ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-600" />
                                  <span>تم النسخ</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>نسخ رابط البث</span>
                                </>
                              )}
                            </button>
                          </div>
                          <div
                            dir="ltr"
                            className="font-mono text-[11px] text-slate-500 truncate"
                          >
                            {cand.streamUrl}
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
                    التحكم اليدوي في روابط البث وترتيب البدائل
                  </h4>
                  {selectedChannelStreams.map((st) => {
                    const srvName =
                      serverMap.get(st.serverId)?.name ||
                      st.serverName ||
                      st.serverId;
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

                        <div
                          dir="ltr"
                          className="font-mono text-[11px] text-slate-500 bg-slate-50 px-2 py-1 rounded truncate"
                        >
                          {st.streamUrl}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono tabular-nums text-slate-600">
                            النقاط: {st.priorityScore} · الأعطال: {st.failCount ?? 0}
                          </span>
                          <div className="flex flex-wrap items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleCopyStreamUrl(st.id, st.streamUrl)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-slate-100 hover:bg-slate-200 text-slate-800 rounded cursor-pointer"
                            >
                              {copiedId === st.id ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-600" />
                                  <span>تم النسخ</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>نسخ رابط البث</span>
                                </>
                              )}
                            </button>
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
                            <button
                              type="button"
                              onClick={() => handleDeleteSingleStream(st)}
                              aria-label="حذف هذا الرابط"
                              className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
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
      )}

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
