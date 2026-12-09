import type {
  DeviceAccessEvaluation,
  DeviceRecord,
  SubscriptionRecord,
} from './types';

function isExpired(isoDate: string | null | undefined, nowMs: number): boolean {
  if (!isoDate) return true;
  const ts = Date.parse(isoDate);
  if (!Number.isFinite(ts)) return true;
  return ts <= nowMs;
}

/**
 * Clamps device expiration so it NEVER exceeds its parent subscription's expiresAt.
 */
export function clampDeviceExpiration(
  deviceExpiresAt: string | null | undefined,
  subscriptionExpiresAt: string | null | undefined
): { expiresAt: string; wasClamped: boolean } {
  const cleanDev = (deviceExpiresAt || '').trim();
  const cleanSub = (subscriptionExpiresAt || '').trim();

  if (!cleanSub) {
    return { expiresAt: cleanDev, wasClamped: false };
  }

  const subMs = Date.parse(cleanSub);
  if (!Number.isFinite(subMs)) {
    return { expiresAt: cleanDev, wasClamped: false };
  }

  if (!cleanDev) {
    return { expiresAt: cleanSub, wasClamped: true };
  }

  const devMs = Date.parse(cleanDev);
  if (!Number.isFinite(devMs) || devMs > subMs) {
    return { expiresAt: cleanSub, wasClamped: true };
  }

  return { expiresAt: cleanDev, wasClamped: false };
}

export function evaluateDeviceAccess(params: {
  device: DeviceRecord | null;
  subscription: SubscriptionRecord | null;
  activeDevicesInSubscriptionCount?: number;
  isActivating?: boolean;
  nowMs?: number;
}): DeviceAccessEvaluation {
  const {
    device,
    subscription,
    activeDevicesInSubscriptionCount = 0,
    isActivating = false,
    nowMs = Date.now(),
  } = params;

  if (!device) {
    return {
      allowed: false,
      reasonCode: 'DEVICE_NOT_FOUND',
      userMessage: 'الجهاز غير مسجل في النظام. يرجى التواصل مع الإدارة لتفعيله.',
      deviceId: '',
      deviceStatus: 'missing',
      expiresAt: null,
      clampedBySubscription: false,
      subscriptionExpiresAt: null,
      blockReason: 'الجهاز غير مسجل',
      paywallRequired: true,
      subscriptionId: null,
      subscriptionStatus: null,
      maxDevices: null,
    };
  }

  const customReason = device.blockReason?.trim();
  const clamped = subscription
    ? clampDeviceExpiration(device.expiresAt, subscription.expiresAt)
    : { expiresAt: device.expiresAt, wasClamped: false };
  const effectiveExpiresAt = clamped.expiresAt || device.expiresAt;

  if (device.status !== 'active') {
    const defaultMsg =
      device.status === 'suspended'
        ? 'تم إيقاف هذا الجهاز مؤقتاً من قبل الإدارة.'
        : device.status === 'expired'
          ? 'انتهت صلاحية اشتراك هذا الجهاز.'
          : 'الجهاز بانتظار التفعيل من الإدارة.';

    const reasonCode =
      device.status === 'suspended'
        ? 'DEVICE_SUSPENDED'
        : device.status === 'expired'
          ? 'DEVICE_EXPIRED'
          : 'DEVICE_PENDING';

    return {
      allowed: false,
      reasonCode,
      userMessage: customReason || defaultMsg,
      deviceId: device.deviceId,
      deviceStatus: device.status,
      expiresAt: effectiveExpiresAt,
      clampedBySubscription: clamped.wasClamped,
      subscriptionExpiresAt: subscription?.expiresAt ?? null,
      blockReason: customReason || defaultMsg,
      paywallRequired: true,
      subscriptionId: device.subscriptionId,
      subscriptionStatus: subscription?.status ?? null,
      maxDevices: subscription?.maxDevices ?? null,
    };
  }

  if (device.subscriptionId) {
    if (!subscription) {
      const msg = customReason || 'الاشتراك المرتبط بهذا الجهاز غير موجود.';
      return {
        allowed: false,
        reasonCode: 'SUBSCRIPTION_NOT_FOUND',
        userMessage: msg,
        deviceId: device.deviceId,
        deviceStatus: device.status,
        expiresAt: effectiveExpiresAt,
        clampedBySubscription: false,
        subscriptionExpiresAt: null,
        blockReason: msg,
        paywallRequired: true,
        subscriptionId: device.subscriptionId,
        subscriptionStatus: null,
        maxDevices: null,
      };
    }

    if (subscription.status !== 'active') {
      const msg =
        customReason ||
        (subscription.status === 'suspended'
          ? 'تم إيقاف باقة الاشتراك المرتبطة بهذا الجهاز.'
          : 'انتهت صلاحية باقة الاشتراك المرتبطة بهذا الجهاز.');
      return {
        allowed: false,
        reasonCode:
          subscription.status === 'suspended'
            ? 'SUBSCRIPTION_SUSPENDED'
            : 'SUBSCRIPTION_EXPIRED',
        userMessage: msg,
        deviceId: device.deviceId,
        deviceStatus: device.status,
        expiresAt: effectiveExpiresAt,
        clampedBySubscription: clamped.wasClamped,
        subscriptionExpiresAt: subscription.expiresAt,
        blockReason: msg,
        paywallRequired: true,
        subscriptionId: subscription.id,
        subscriptionStatus: subscription.status,
        maxDevices: subscription.maxDevices,
      };
    }

    if (isExpired(subscription.expiresAt, nowMs)) {
      const msg = customReason || 'انتهت مدة باقة الاشتراك. يرجى التجديد للمتابعة.';
      return {
        allowed: false,
        reasonCode: 'SUBSCRIPTION_EXPIRED',
        userMessage: msg,
        deviceId: device.deviceId,
        deviceStatus: device.status,
        expiresAt: subscription.expiresAt,
        clampedBySubscription: clamped.wasClamped,
        subscriptionExpiresAt: subscription.expiresAt,
        blockReason: msg,
        paywallRequired: true,
        subscriptionId: subscription.id,
        subscriptionStatus: 'expired',
        maxDevices: subscription.maxDevices,
      };
    }

    if (isExpired(effectiveExpiresAt, nowMs)) {
      const msg = customReason || 'انتهت صلاحية تفعيل الجهاز. يرجى تجديد الاشتراك.';
      return {
        allowed: false,
        reasonCode: 'DEVICE_EXPIRED',
        userMessage: msg,
        deviceId: device.deviceId,
        deviceStatus: 'expired',
        expiresAt: effectiveExpiresAt,
        clampedBySubscription: clamped.wasClamped,
        subscriptionExpiresAt: subscription.expiresAt,
        blockReason: msg,
        paywallRequired: true,
        subscriptionId: device.subscriptionId,
        subscriptionStatus: subscription.status,
        maxDevices: subscription.maxDevices,
      };
    }

    const limitExceeded = isActivating
      ? activeDevicesInSubscriptionCount >= subscription.maxDevices
      : activeDevicesInSubscriptionCount > subscription.maxDevices;

    if (limitExceeded) {
      const msg =
        customReason ||
        `تم تجاوز الحد الأقصى للأجهزة المسموحة (${subscription.maxDevices}) في هذا الاشتراك.`;
      return {
        allowed: false,
        reasonCode: 'MAX_DEVICES_EXCEEDED',
        userMessage: msg,
        deviceId: device.deviceId,
        deviceStatus: device.status,
        expiresAt: effectiveExpiresAt,
        clampedBySubscription: clamped.wasClamped,
        subscriptionExpiresAt: subscription.expiresAt,
        blockReason: msg,
        paywallRequired: true,
        subscriptionId: subscription.id,
        subscriptionStatus: subscription.status,
        maxDevices: subscription.maxDevices,
      };
    }
  } else if (isExpired(effectiveExpiresAt, nowMs)) {
    const msg = customReason || 'انتهت صلاحية تفعيل الجهاز. يرجى تجديد الاشتراك.';
    return {
      allowed: false,
      reasonCode: 'DEVICE_EXPIRED',
      userMessage: msg,
      deviceId: device.deviceId,
      deviceStatus: 'expired',
      expiresAt: effectiveExpiresAt,
      clampedBySubscription: false,
      subscriptionExpiresAt: null,
      blockReason: msg,
      paywallRequired: true,
      subscriptionId: device.subscriptionId,
      subscriptionStatus: null,
      maxDevices: null,
    };
  }

  return {
    allowed: true,
    reasonCode: 'ALLOWED',
    userMessage: 'الجهاز مفعّل ومصرح له بالوصول إلى القنوات.',
    deviceId: device.deviceId,
    deviceStatus: device.status,
    expiresAt: effectiveExpiresAt,
    clampedBySubscription: clamped.wasClamped,
    subscriptionExpiresAt: subscription?.expiresAt ?? null,
    blockReason: '',
    paywallRequired: false,
    subscriptionId: device.subscriptionId,
    subscriptionStatus: subscription?.status ?? null,
    maxDevices: subscription?.maxDevices ?? null,
  };
}
