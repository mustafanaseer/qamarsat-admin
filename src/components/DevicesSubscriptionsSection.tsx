import React, { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Lock,
  Plus,
  ShieldAlert,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  clampDeviceExpiration,
  evaluateDeviceAccess,
} from '../domain/deviceAccessEvaluator';
import type {
  DeviceRecord,
  DeviceStatus,
  SubscriptionRecord,
  SubscriptionStatus,
} from '../domain/types';
import {
  deleteDevice,
  deleteSubscription,
  listSubscriptions,
  quickUpdateDeviceAccess,
  saveDevice,
  saveSubscription,
  subscribeDevicesLive,
  subscribeSingleDeviceLive,
} from '../services/deviceSubscriptionService';
import { OperationType, handleFirestoreError } from '../services/firebase';

export const DevicesSubscriptionsSection: React.FC<{
  canManageSubscriptions: boolean;
}> = ({ canManageSubscriptions }) => {
  const [subTab, setSubTab] = useState<'devices' | 'subscriptions' | 'live_test'>(
    'devices'
  );
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Device add/edit modal
  const [editingDevice, setEditingDevice] = useState<Partial<DeviceRecord> | null>(
    null
  );
  const [isNewDevice, setIsNewDevice] = useState(true);

  // Subscription add/edit modal
  const [editingSub, setEditingSub] =
    useState<Partial<SubscriptionRecord> | null>(null);
  const [isNewSub, setIsNewSub] = useState(true);

  // Live onSnapshot Player Disconnect Simulator
  const [watchedDeviceId, setWatchedDeviceId] = useState<string>('');
  const [watchedDevice, setWatchedDevice] = useState<DeviceRecord | null>(null);

  const loadSubscriptions = async () => {
    try {
      const subs = await listSubscriptions();
      setSubscriptions(subs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل الاشتراكات.');
    }
  };

  useEffect(() => {
    void loadSubscriptions();
    const unsub = subscribeDevicesLive(
      (rows) => {
        setDevices(rows);
        setLoading(false);
        setWatchedDeviceId((prev) => prev || rows[0]?.deviceId || '');
      },
      (err) => {
        setLoading(false);
        try {
          handleFirestoreError(err, OperationType.LIST, 'devices');
        } catch (wrapped) {
          setError(
            wrapped instanceof Error ? wrapped.message : 'تعذر مزامنة الأجهزة.'
          );
        }
      }
    );
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!watchedDeviceId) {
      setWatchedDevice(null);
      return;
    }
    const unsub = subscribeSingleDeviceLive(
      watchedDeviceId,
      (docData) => setWatchedDevice(docData),
      () => setWatchedDevice(null)
    );
    return () => unsub();
  }, [watchedDeviceId]);

  const subMap = useMemo(() => {
    const m = new Map<string, SubscriptionRecord>();
    for (const s of subscriptions) m.set(s.id, s);
    return m;
  }, [subscriptions]);

  const activeCountBySub = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of devices) {
      if (d.subscriptionId && d.status === 'active') {
        counts.set(d.subscriptionId, (counts.get(d.subscriptionId) || 0) + 1);
      }
    }
    return counts;
  }, [devices]);

  const watchedEvaluation = useMemo(() => {
    if (!watchedDevice) return null;
    const sub = watchedDevice.subscriptionId
      ? subMap.get(watchedDevice.subscriptionId) || null
      : null;
    const activeCount = watchedDevice.subscriptionId
      ? activeCountBySub.get(watchedDevice.subscriptionId) || 0
      : 0;
    return evaluateDeviceAccess({
      device: watchedDevice,
      subscription: sub,
      activeDevicesInSubscriptionCount: activeCount,
    });
  }, [watchedDevice, subMap, activeCountBySub]);

  const handleQuickSuspend = async (dev: DeviceRecord) => {
    setError(null);
    try {
      await quickUpdateDeviceAccess({
        deviceId: dev.deviceId,
        status: 'suspended',
        blockReason:
          dev.blockReason || 'تم فصل الجهاز من لوحة الإدارة. يرجى مراجعة الاشتراك.',
      });
      setFeedback(`تم فصل الجهاز ${dev.deviceName} لحظياً.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر فصل الجهاز.');
    }
  };

  const handleQuickActivate = async (dev: DeviceRecord) => {
    setError(null);
    try {
      if (dev.subscriptionId) {
        const sub = subMap.get(dev.subscriptionId);
        const currentActive = activeCountBySub.get(dev.subscriptionId) || 0;
        if (sub && dev.status !== 'active' && currentActive >= sub.maxDevices) {
          throw new Error(
            `تجاوز الحد الأقصى للأجهزة (${sub.maxDevices}) في الاشتراك "${sub.label}".`
          );
        }
      }
      await quickUpdateDeviceAccess({
        deviceId: dev.deviceId,
        status: 'active',
        blockReason: '',
      });
      setFeedback(`تم إعادة تفعيل الجهاز ${dev.deviceName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تفعيل الجهاز.');
    }
  };

  const handleExtend30Days = async (dev: DeviceRecord) => {
    setError(null);
    try {
      const sub = dev.subscriptionId ? subMap.get(dev.subscriptionId) : null;
      const baseMs = Math.max(Date.now(), Date.parse(dev.expiresAt) || Date.now());
      const rawNextIso = new Date(baseMs + 30 * 24 * 60 * 60 * 1000).toISOString();
      const clamped = clampDeviceExpiration(rawNextIso, sub?.expiresAt);

      await quickUpdateDeviceAccess({
        deviceId: dev.deviceId,
        status: 'active',
        expiresAt: clamped.expiresAt,
        blockReason: '',
      });
      setFeedback(
        clamped.wasClamped && sub
          ? `تم تمديد ${dev.deviceName} وتقييد الصلاحية تلقائياً بسقف الاشتراك (${sub.expiresAt.slice(0, 10)}).`
          : `تم تمديد صلاحية ${dev.deviceName} لمدة 30 يوماً.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تمديد الصلاحية.');
    }
  };

  const handleSaveDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDevice) return;
    setError(null);
    try {
      const sub = editingDevice.subscriptionId
        ? subMap.get(editingDevice.subscriptionId) || null
        : null;

      if (
        editingDevice.status === 'active' &&
        editingDevice.subscriptionId
      ) {
        const existingDev = devices.find(
          (d) => d.deviceId === editingDevice.deviceId
        );
        const wasAlreadyActiveOnSameSub =
          existingDev?.status === 'active' &&
          existingDev?.subscriptionId === editingDevice.subscriptionId;
        const count = activeCountBySub.get(editingDevice.subscriptionId) || 0;
        if (sub && !wasAlreadyActiveOnSameSub && count >= sub.maxDevices) {
          throw new Error(
            `لا يمكن تفعيل الجهاز: الاشتراك "${sub.label}" وصل للحد الأقصى (${sub.maxDevices} أجهزة).`
          );
        }
      }

      const rawExpiresIso =
        editingDevice.expiresAt ||
        new Date(Date.now() + 30 * 86400000).toISOString();
      const clamped = clampDeviceExpiration(rawExpiresIso, sub?.expiresAt);

      await saveDevice({
        deviceId:
          editingDevice.deviceId || `dev_${Date.now().toString(36)}`,
        deviceName: editingDevice.deviceName || '',
        platform: editingDevice.platform || 'Android TV',
        model: editingDevice.model || 'Box',
        subscriptionId: editingDevice.subscriptionId || null,
        status: (editingDevice.status as DeviceStatus) || 'active',
        expiresAt: clamped.expiresAt,
        blockReason: editingDevice.blockReason || '',
        isNew: isNewDevice,
      });
      setEditingDevice(null);
      setFeedback(
        clamped.wasClamped && sub
          ? `تم حفظ الجهاز وتقييد تاريخ انتهائه تلقائياً بسقف الاشتراك (${sub.expiresAt.slice(0, 10)}).`
          : isNewDevice
            ? 'تم تسجيل الجهاز بنجاح.'
            : 'تم تحديث بيانات الجهاز.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ الجهاز.');
    }
  };

  const handleSaveSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSub) return;
    setError(null);
    try {
      await saveSubscription({
        id: editingSub.id || `sub_${Date.now().toString(36)}`,
        label: editingSub.label || '',
        planType: editingSub.planType || 'annual',
        maxDevices: Number(editingSub.maxDevices ?? 1),
        startsAt: editingSub.startsAt || new Date().toISOString(),
        expiresAt:
          editingSub.expiresAt ||
          new Date(Date.now() + 365 * 86400000).toISOString(),
        status: (editingSub.status as SubscriptionStatus) || 'active',
        notes: editingSub.notes || '',
        isNew: isNewSub,
      });
      setEditingSub(null);
      await loadSubscriptions();
      setFeedback(isNewSub ? 'تم إنشاء الاشتراك.' : 'تم تحديث الاشتراك.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ الاشتراك.');
    }
  };

  const renderDeviceStatusLabel = (dev: DeviceRecord) => {
    const sub = dev.subscriptionId ? subMap.get(dev.subscriptionId) || null : null;
    const evalRes = evaluateDeviceAccess({
      device: dev,
      subscription: sub,
      activeDevicesInSubscriptionCount: dev.subscriptionId
        ? activeCountBySub.get(dev.subscriptionId) || 0
        : 0,
    });
    if (evalRes.allowed) {
      return (
        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>مفعّل</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-red-700 font-medium">
        <Ban className="w-3.5 h-3.5" />
        <span>
          {dev.status === 'suspended'
            ? 'مفصول'
            : dev.status === 'pending'
              ? 'قيد الانتظار'
              : 'منتهي / محجوب'}
        </span>
      </span>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            إدارة الأجهزة والاشتراكات والفصل التلقائي
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            تحديث لحظي عبر Firestore (onSnapshot) لفصل الأجهزة وتقييد عدد
            الأجهزة المسموح لكل اشتراك.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setSubTab('devices')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                subTab === 'devices'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              الأجهزة ({devices.length})
            </button>
            {canManageSubscriptions && (
              <button
                type="button"
                onClick={() => setSubTab('subscriptions')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  subTab === 'subscriptions'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                الاشتراكات ({subscriptions.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => setSubTab('live_test')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                subTab === 'live_test'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              مراقب الفصل اللحظي
            </button>
          </div>

          {subTab === 'devices' && (
            <button
              type="button"
              onClick={() => {
                setIsNewDevice(true);
                setEditingDevice({
                  deviceId: `dev_${Date.now().toString(36)}`,
                  deviceName: '',
                  platform: 'Android TV',
                  model: 'NVIDIA Shield',
                  subscriptionId: subscriptions[0]?.id || null,
                  status: 'active',
                  expiresAt: new Date(
                    Date.now() + 30 * 86400000
                  ).toISOString(),
                  blockReason: '',
                });
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white rounded-lg whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>تسجيل جهاز</span>
            </button>
          )}

          {subTab === 'subscriptions' && canManageSubscriptions && (
            <button
              type="button"
              onClick={() => {
                setIsNewSub(true);
                setEditingSub({
                  id: `sub_${Date.now().toString(36)}`,
                  label: '',
                  planType: 'سنوي - عائلي',
                  maxDevices: 3,
                  startsAt: new Date().toISOString(),
                  expiresAt: new Date(
                    Date.now() + 365 * 86400000
                  ).toISOString(),
                  status: 'active',
                  notes: '',
                });
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white rounded-lg whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>إضافة اشتراك</span>
            </button>
          )}
        </div>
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

      {subTab === 'devices' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {loading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-12 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : devices.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              لا توجد أجهزة مسجلة حتى الآن. أضف جهازاً للبدء في إدارة الصلاحيات
              والفصل التلقائي.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">الجهاز والمعرف</th>
                    <th className="py-3 px-4">المنصة والموديل</th>
                    <th className="py-3 px-4">الاشتراك</th>
                    <th className="py-3 px-4">الحالة والانتهاء</th>
                    <th className="py-3 px-4">تحكم فوري</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {devices.map((dev) => {
                    const linkedSub = dev.subscriptionId
                      ? subMap.get(dev.subscriptionId)
                      : null;
                    return (
                      <tr key={dev.deviceId} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-slate-900">
                            {dev.deviceName}
                          </div>
                          <div dir="ltr" className="font-mono text-xs text-slate-500">
                            {dev.deviceId}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-600">
                          {dev.platform} · {dev.model}
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-700">
                          {linkedSub ? linkedSub.label : 'بدون باقة'}
                        </td>
                        <td className="py-3.5 px-4 text-xs space-y-0.5">
                          {(() => {
                            const clamped = clampDeviceExpiration(
                              dev.expiresAt,
                              linkedSub?.expiresAt
                            );
                            return (
                              <>
                                <div>{renderDeviceStatusLabel(dev)}</div>
                                <div
                                  dir="ltr"
                                  className="font-mono tabular-nums text-slate-500"
                                >
                                  ينتهي: {clamped.expiresAt.slice(0, 10)}
                                  {clamped.wasClamped && (
                                    <span className="text-amber-700 ms-1">
                                      (مقيد بالاشتراك)
                                    </span>
                                  )}
                                </div>
                              </>
                            );
                          })()}
                          {dev.blockReason && (
                            <div className="text-red-600 truncate max-w-xs">
                              {dev.blockReason}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {dev.status === 'active' ? (
                              <button
                                type="button"
                                onClick={() => handleQuickSuspend(dev)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-red-50 hover:bg-red-100 text-red-700 rounded-md whitespace-nowrap cursor-pointer"
                              >
                                <Lock className="w-3.5 h-3.5" />
                                <span>فصل فوري</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleQuickActivate(dev)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-md whitespace-nowrap cursor-pointer"
                              >
                                <Unlock className="w-3.5 h-3.5" />
                                <span>تفعيل</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => handleExtend30Days(dev)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-md whitespace-nowrap cursor-pointer"
                            >
                              <CalendarPlus className="w-3.5 h-3.5" />
                              <span>+30 يوم</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setIsNewDevice(false);
                                setEditingDevice(dev);
                              }}
                              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                            >
                              تعديل
                            </button>

                            <button
                              type="button"
                              onClick={() => deleteDevice(dev.deviceId)}
                              aria-label={`حذف ${dev.deviceName}`}
                              className="p-1.5 text-slate-400 hover:text-red-600 rounded cursor-pointer"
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
      )}

      {subTab === 'subscriptions' && canManageSubscriptions && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {subscriptions.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              لا توجد باقات اشتراك مسجلة بعد.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">الاشتراك والخطة</th>
                    <th className="py-3 px-4">الأجهزة النشطة / الحد</th>
                    <th className="py-3 px-4">الصلاحية</th>
                    <th className="py-3 px-4">الحالة</th>
                    <th className="py-3 px-4">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {subscriptions.map((sub) => {
                    const activeCount = activeCountBySub.get(sub.id) || 0;
                    return (
                      <tr key={sub.id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-slate-900">
                            {sub.label}
                          </div>
                          <div className="text-xs text-slate-500">
                            {sub.planType} · <span className="font-mono">{sub.id}</span>
                          </div>
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-xs font-semibold text-slate-900">
                          {activeCount} / {sub.maxDevices}
                        </td>
                        <td
                          dir="ltr"
                          className="py-3.5 px-4 font-mono tabular-nums text-xs text-slate-600"
                        >
                          {sub.startsAt.slice(0, 10)} → {sub.expiresAt.slice(0, 10)}
                        </td>
                        <td className="py-3.5 px-4 text-xs font-medium">
                          {sub.status === 'active' ? (
                            <span className="text-emerald-700">نشط</span>
                          ) : sub.status === 'suspended' ? (
                            <span className="text-red-700">موقوف</span>
                          ) : (
                            <span className="text-amber-700">منتهي</span>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setIsNewSub(false);
                                setEditingSub(sub);
                              }}
                              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                            >
                              تعديل
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteSubscription(sub.id);
                                await loadSubscriptions();
                              }}
                              aria-label={`حذف ${sub.label}`}
                              className="p-1.5 text-slate-400 hover:text-red-600 rounded cursor-pointer"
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
      )}

      {subTab === 'live_test' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                محاكاة الاستماع اللحظي على تطبيق المشغّل (onSnapshot)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                اختر جهازاً لمراقبة حالته لحظياً؛ عند فصله من جدول الأجهزة تتبدل
                شاشة المشغّل تلقائياً إلى شاشة الاشتراك المطلوب.
              </p>
            </div>
            <select
              aria-label="اختر جهازاً للمراقبة اللحظية"
              value={watchedDeviceId}
              onChange={(e) => setWatchedDeviceId(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white min-w-56"
            >
              {devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.deviceName} ({d.deviceId})
                </option>
              ))}
            </select>
          </div>

          {!watchedEvaluation ? (
            <p className="text-sm text-slate-500 py-8 text-center">
              سجّل جهازاً أولاً لمراقبة استجابة المشغّل اللحظية.
            </p>
          ) : watchedEvaluation.allowed ? (
            <div className="p-6 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start justify-between gap-4">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-emerald-900 font-bold text-base">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                  <span>الجهاز مصرح له — قائمة القنوات مفتوحة</span>
                </div>
                <p className="text-xs text-emerald-800">
                  {watchedEvaluation.userMessage} · ينتهي في{' '}
                  <span dir="ltr" className="font-mono">
                    {watchedEvaluation.expiresAt?.slice(0, 10)}
                  </span>
                </p>
              </div>
              {watchedDevice && (
                <button
                  type="button"
                  onClick={() => handleQuickSuspend(watchedDevice)}
                  className="px-3.5 py-2 text-xs font-semibold bg-red-700 hover:bg-red-800 text-white rounded-lg cursor-pointer shrink-0"
                >
                  اختبار الفصل اللحظي الآن
                </button>
              )}
            </div>
          ) : (
            <div className="p-6 bg-red-50 border border-red-200 rounded-xl flex items-start justify-between gap-4">
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-red-900 font-bold text-base">
                  <ShieldAlert className="w-5 h-5 text-red-600" />
                  <span>تم حجب القنوات — الاشتراك مطلوب (Paywall Active)</span>
                </div>
                <p className="text-sm text-red-800 font-medium">
                  {watchedEvaluation.userMessage}
                </p>
                <div className="flex items-center gap-3 text-xs text-red-700 font-mono">
                  <span>الرمز: {watchedEvaluation.reasonCode}</span>
                  <span>·</span>
                  <span className="flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    تاريخ الانتهاء: {watchedEvaluation.expiresAt?.slice(0, 10) || 'غير محدد'}
                  </span>
                </div>
              </div>
              {watchedDevice && watchedDevice.status !== 'active' && (
                <button
                  type="button"
                  onClick={() => handleQuickActivate(watchedDevice)}
                  className="px-3.5 py-2 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg cursor-pointer shrink-0"
                >
                  إعادة التفعيل الآن
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Device Edit Modal */}
      {editingDevice && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">
              {isNewDevice ? 'تسجيل جهاز جديد' : 'تعديل بيانات الجهاز'}
            </h3>
            <form onSubmit={handleSaveDevice} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  اسم الجهاز
                </label>
                <input
                  type="text"
                  required
                  placeholder="مثال: شاشة الصالة"
                  value={editingDevice.deviceName || ''}
                  onChange={(e) =>
                    setEditingDevice({
                      ...editingDevice,
                      deviceName: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    المنصة
                  </label>
                  <input
                    type="text"
                    required
                    value={editingDevice.platform || ''}
                    onChange={(e) =>
                      setEditingDevice({
                        ...editingDevice,
                        platform: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    الموديل
                  </label>
                  <input
                    type="text"
                    required
                    value={editingDevice.model || ''}
                    onChange={(e) =>
                      setEditingDevice({
                        ...editingDevice,
                        model: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    الباقة / الاشتراك
                  </label>
                  <select
                    value={editingDevice.subscriptionId || ''}
                    onChange={(e) =>
                      setEditingDevice({
                        ...editingDevice,
                        subscriptionId: e.target.value || null,
                      })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="">بدون اشتراك</option>
                    {subscriptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label} (حد {s.maxDevices})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    الحالة
                  </label>
                  <select
                    value={editingDevice.status || 'active'}
                    onChange={(e) =>
                      setEditingDevice({
                        ...editingDevice,
                        status: e.target.value as DeviceStatus,
                      })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="active">مفعّل (Active)</option>
                    <option value="suspended">مفصول (Suspended)</option>
                    <option value="expired">منتهي (Expired)</option>
                    <option value="pending">قيد الانتظار (Pending)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  تاريخ الانتهاء (ISO)
                </label>
                <input
                  type="date"
                  required
                  value={(editingDevice.expiresAt || '').slice(0, 10)}
                  onChange={(e) =>
                    setEditingDevice({
                      ...editingDevice,
                      expiresAt: new Date(
                        `${e.target.value}T23:59:59.000Z`
                      ).toISOString(),
                    })
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  رسالة الفصل المخصصة للمستخدم (عند التعطيل/الانتهاء)
                </label>
                <input
                  type="text"
                  placeholder="مثال: انتهت باقتك، يرجى التواصل للتجديد"
                  value={editingDevice.blockReason || ''}
                  onChange={(e) =>
                    setEditingDevice({
                      ...editingDevice,
                      blockReason: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingDevice(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
                >
                  حفظ الجهاز
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Subscription Modal */}
      {editingSub && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">
              {isNewSub ? 'إنشاء باقة اشتراك' : 'تعديل باقة الاشتراك'}
            </h3>
            <form onSubmit={handleSaveSubscription} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  اسم الباقة / العميل
                </label>
                <input
                  type="text"
                  required
                  value={editingSub.label || ''}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, label: e.target.value })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    نوع الخطة
                  </label>
                  <input
                    type="text"
                    required
                    value={editingSub.planType || ''}
                    onChange={(e) =>
                      setEditingSub({ ...editingSub, planType: e.target.value })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    الحد الأقصى للأجهزة
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    required
                    value={editingSub.maxDevices ?? 1}
                    onChange={(e) =>
                      setEditingSub({
                        ...editingSub,
                        maxDevices: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    تاريخ الانتهاء
                  </label>
                  <input
                    type="date"
                    required
                    value={(editingSub.expiresAt || '').slice(0, 10)}
                    onChange={(e) =>
                      setEditingSub({
                        ...editingSub,
                        expiresAt: new Date(
                          `${e.target.value}T23:59:59.000Z`
                        ).toISOString(),
                      })
                    }
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    حالة الاشتراك
                  </label>
                  <select
                    value={editingSub.status || 'active'}
                    onChange={(e) =>
                      setEditingSub({
                        ...editingSub,
                        status: e.target.value as SubscriptionStatus,
                      })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="active">نشط</option>
                    <option value="suspended">موقوف</option>
                    <option value="expired">منتهي</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  ملاحظات
                </label>
                <input
                  type="text"
                  value={editingSub.notes || ''}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, notes: e.target.value })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingSub(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
                >
                  حفظ الباقة
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
