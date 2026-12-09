import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { evaluateDeviceAccess } from '../domain/deviceAccessEvaluator';
import { resolvePlaybackCandidates } from '../domain/playbackResolver';
import type {
  ChannelRecord,
  ChannelStreamRecord,
  DeviceRecord,
  ServerRecord,
  SubscriptionRecord,
} from '../domain/types';
import { listAllStreams, listChannels } from '../services/channelService';
import {
  listSubscriptions,
  subscribeDevicesLive,
} from '../services/deviceSubscriptionService';
import { listServers } from '../services/serverService';

export const IntegrationManifestSection: React.FC<{
  canReadServers: boolean;
}> = ({ canReadServers }) => {
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRecord[]>([]);
  const [channels, setChannels] = useState<ChannelRecord[]>([]);
  const [streams, setStreams] = useState<ChannelStreamRecord[]>([]);
  const [servers, setServers] = useState<ServerRecord[]>([]);

  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [selectedChannelId, setSelectedChannelId] = useState('');
  const [copiedKey, setCopiedKey] = useState<'device' | 'manifest' | null>(null);

  const sessionRef = useRef(0);

  useEffect(() => {
    const reqId = ++sessionRef.current;
    const loadAll = async () => {
      try {
        const [subs, chs, sts, srvs] = await Promise.all([
          listSubscriptions().catch(() => []),
          listChannels(150).catch(() => []),
          listAllStreams(400).catch(() => []),
          canReadServers ? listServers().catch(() => []) : Promise.resolve([]),
        ]);
        if (reqId !== sessionRef.current) return;
        setSubscriptions(subs);
        setChannels(chs);
        setStreams(sts);
        setServers(srvs);
        if (chs[0]) setSelectedChannelId((prev) => prev || chs[0].id);
      } catch {
        // Handled per sub-call
      }
    };
    void loadAll();

    const unsub = subscribeDevicesLive(
      (rows) => {
        setDevices(rows);
        if (rows[0]) setSelectedDeviceId((prev) => prev || rows[0].deviceId);
      },
      () => undefined
    );
    return () => unsub();
  }, [canReadServers]);

  const deviceStatusOutput = useMemo(() => {
    const dev = devices.find((d) => d.deviceId === selectedDeviceId) || null;
    const sub =
      dev?.subscriptionId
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

  const copyJson = async (key: 'device' | 'manifest', payload: unknown) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Ignore
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-900">
          مخرجات التكامل مع تطبيق المشغّل (JSON)
        </h2>
        <p className="text-sm text-slate-600 mt-0.5">
          يقرأ تطبيق المشغّل النهائي حالة تفعيل الجهاز والروابط المرتبة فقط
          دون أي وصول لبيانات السيرفرات السرية أو البث عبر خادمنا.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Device Access Status JSON */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                1. مخرج حالة تفعيل الجهاز (Device Access Status)
              </h3>
              <p className="text-xs text-slate-500">
                يحدد السماح أو إظهار شاشة الاشتراك المطلوب
              </p>
            </div>
            <button
              type="button"
              onClick={() => copyJson('device', deviceStatusOutput)}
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
              onClick={() => copyJson('manifest', playbackManifestOutput)}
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
    </div>
  );
};
