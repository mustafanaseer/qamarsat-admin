import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import type {
  ChannelStreamRecord,
  FailoverEventRecord,
  ServerRecord,
} from '../domain/types';
import {
  deleteFailoverEvent,
  listAllStreams,
  listFailoverEvents,
  resetStreamHealth,
} from '../services/channelService';
import { listServers, resetServerHealth } from '../services/serverService';

export const FailoverLogsSection: React.FC = () => {
  const [events, setEvents] = useState<FailoverEventRecord[]>([]);
  const [servers, setServers] = useState<ServerRecord[]>([]);
  const [streams, setStreams] = useState<ChannelStreamRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const sessionRef = useRef(0);

  const loadLogs = async () => {
    const reqId = ++sessionRef.current;
    setLoading(true);
    setError(null);
    try {
      const [evRows, srvRows, stRows] = await Promise.all([
        listFailoverEvents(100),
        listServers(),
        listAllStreams(300),
      ]);
      if (reqId !== sessionRef.current) return;
      setEvents(evRows);
      setServers(srvRows);
      setStreams(stRows);
    } catch (err) {
      if (reqId !== sessionRef.current) return;
      setError(err instanceof Error ? err.message : 'تعذر تحميل سجل الأعطال.');
    } finally {
      if (reqId === sessionRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void loadLogs();
  }, []);

  const impairedServers = useMemo(
    () =>
      servers.filter(
        (s) =>
          s.failCount > 0 ||
          (s.tempDisabledUntil && Date.parse(s.tempDisabledUntil) > Date.now())
      ),
    [servers]
  );

  const impairedStreams = useMemo(
    () =>
      streams.filter(
        (st) =>
          !st.isHealthy ||
          (st.failCount ?? 0) > 0 ||
          (st.tempDisabledUntil && Date.parse(st.tempDisabledUntil) > Date.now())
      ),
    [streams]
  );

  const handleResetServer = async (serverId: string) => {
    setError(null);
    try {
      await resetServerHealth(serverId);
      await loadLogs();
      setFeedback('تم تصفير عدادات السيرفر وفك الحظر المؤقت.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تصفير السيرفر.');
    }
  };

  const handleResetStream = async (streamId: string) => {
    setError(null);
    try {
      await resetStreamHealth(streamId);
      await loadLogs();
      setFeedback('تم تصفير أعطال الرابط وإعادته للخدمة.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تصفير الرابط.');
    }
  };

  const handleDeleteEvent = async (id: string) => {
    setError(null);
    try {
      await deleteFailoverEvent(id);
      await loadLogs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف السجل.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-900">
          مراقبة الأعطال والتحويل التلقائي (Failover)
        </h2>
        <p className="text-sm text-slate-600 mt-0.5">
          متابعة السيرفرات والروابط الأكثر تعرضاً للفشل مع إمكانية فك الحظر
          المؤقت وتصفير العدادات يدوياً.
        </p>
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

      {/* Summary of Impaired Servers & Streams */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-slate-900">
            سيرفرات مسجل عليها أعطال أو حظر مؤقت ({impairedServers.length})
          </h3>
          {impairedServers.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">
              جميع السيرفرات تعمل بشكل طبيعي دون أعطال مسجلة.
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {impairedServers.map((srv) => (
                <div
                  key={srv.id}
                  className="py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div>
                    <div className="font-semibold text-slate-900">{srv.name}</div>
                    <div className="text-slate-500 tabular-nums">
                      الأعطال: {srv.failCount}
                      {srv.tempDisabledUntil ? ` · محظور حتى ${srv.tempDisabledUntil}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleResetServer(srv.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 font-medium rounded-md cursor-pointer shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>تصفير وفك الحظر</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-slate-900">
            روابط قنوات متأثرة ({impairedStreams.length})
          </h3>
          {impairedStreams.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">
              لا توجد روابط معطلة أو منخفضة الأولوية حالياً.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
              {impairedStreams.map((st) => (
                <div
                  key={st.id}
                  className="py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 truncate">
                      {st.rawTitle}
                    </div>
                    <div className="text-slate-500 tabular-nums">
                      الأولوية: {st.priorityScore} · الأعطال: {st.failCount ?? 0}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleResetStream(st.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 font-medium rounded-md cursor-pointer shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>إعادة تأهيل</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Failover Events Log Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50">
          <h3 className="text-sm font-bold text-slate-900">
            سجل بلاغات الأعطال الأخيرة
          </h3>
        </div>
        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : events.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            لا توجد بلاغات أعطال مسجلة حتى الآن.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold text-slate-600 bg-slate-50/50">
                  <th className="py-3 px-4">الوقت</th>
                  <th className="py-3 px-4">السيرفر</th>
                  <th className="py-3 px-4">القناة / الرابط</th>
                  <th className="py-3 px-4">سبب الفشل</th>
                  <th className="py-3 px-4">حذف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {events.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-50">
                    <td
                      dir="ltr"
                      className="py-3 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap"
                    >
                      {ev.reportedAt.replace('T', ' ').slice(0, 19)}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-800">
                      {ev.serverId}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600">
                      {ev.channelId} · {ev.streamId}
                    </td>
                    <td className="py-3 px-4 text-slate-800">{ev.reason}</td>
                    <td className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => handleDeleteEvent(ev.id)}
                        aria-label="حذف سجل العطل"
                        className="p-1.5 text-slate-400 hover:text-red-600 rounded cursor-pointer"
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
    </div>
  );
};
