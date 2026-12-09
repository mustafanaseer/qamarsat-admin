import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { MAX_LEN } from '../domain/constants';
import type {
  DeviceRecord,
  DeviceStatus,
  SubscriptionRecord,
  SubscriptionStatus,
} from '../domain/types';
import { bumpCatalogVersion } from './catalogStore';
import {
  OperationType,
  db,
  handleFirestoreError,
  toIsoString,
} from './firebase';

const SUBS_COL = 'subscriptions';
const DEVICES_COL = 'devices';

function mapSubscription(
  id: string,
  data: Record<string, unknown>
): SubscriptionRecord {
  return {
    id,
    label: String(data.label || id),
    planType: String(data.planType || 'standard'),
    maxDevices: Number(data.maxDevices ?? 1),
    startsAt: String(data.startsAt || ''),
    expiresAt: String(data.expiresAt || ''),
    status: (data.status as SubscriptionStatus) || 'active',
    notes: String(data.notes || ''),
    updatedAt: toIsoString(data.updatedAt, new Date().toISOString()),
  };
}

function mapDevice(id: string, data: Record<string, unknown>): DeviceRecord {
  return {
    deviceId: String(data.deviceId || id),
    deviceName: String(data.deviceName || id),
    platform: String(data.platform || 'Android TV'),
    model: String(data.model || 'Unknown'),
    subscriptionId: data.subscriptionId ? String(data.subscriptionId) : null,
    status: (data.status as DeviceStatus) || 'pending',
    expiresAt: String(data.expiresAt || ''),
    blockReason: String(data.blockReason || ''),
    lastSeenAt: data.lastSeenAt ? String(data.lastSeenAt) : null,
    createdAt: toIsoString(data.createdAt, new Date().toISOString()),
    updatedAt: toIsoString(data.updatedAt, new Date().toISOString()),
  };
}

export async function listSubscriptions(): Promise<SubscriptionRecord[]> {
  try {
    const q = query(
      collection(db, SUBS_COL),
      orderBy('expiresAt', 'desc'),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) =>
      mapSubscription(d.id, d.data() as Record<string, unknown>)
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, SUBS_COL);
  }
}

export async function saveSubscription(params: {
  id: string;
  label: string;
  planType: string;
  maxDevices: number;
  startsAt: string;
  expiresAt: string;
  status: SubscriptionStatus;
  notes: string;
  isNew: boolean;
}): Promise<void> {
  const id = params.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_LEN.id);
  if (!id) throw new Error('معرف الاشتراك غير صالح.');
  const path = `${SUBS_COL}/${id}`;

  try {
    const payload = {
      label: params.label.trim().slice(0, MAX_LEN.name),
      planType: params.planType.trim().slice(0, 80) || 'standard',
      maxDevices: Math.max(1, Math.min(1000, Math.round(params.maxDevices))),
      startsAt: params.startsAt.slice(0, 64),
      expiresAt: params.expiresAt.slice(0, 64),
      status: params.status,
      notes: params.notes.trim().slice(0, MAX_LEN.notes),
      updatedAt: serverTimestamp(),
    };
    if (params.isNew) {
      await setDoc(doc(db, SUBS_COL, id), { id, ...payload });
    } else {
      await updateDoc(doc(db, SUBS_COL, id), payload);
    }
    await bumpCatalogVersion().catch(() => undefined);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteSubscription(id: string): Promise<void> {
  const path = `${SUBS_COL}/${id}`;
  try {
    await deleteDoc(doc(db, SUBS_COL, id));
    await bumpCatalogVersion().catch(() => undefined);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export function subscribeDevicesLive(
  onData: (devices: DeviceRecord[]) => void,
  onError: (err: unknown) => void
): () => void {
  const q = query(
    collection(db, DEVICES_COL),
    orderBy('updatedAt', 'desc'),
    limit(200)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const rows = snapshot.docs.map((d) =>
        mapDevice(d.id, d.data() as Record<string, unknown>)
      );
      onData(rows);
    },
    (error) => {
      onError(error);
    }
  );
}

export function subscribeSingleDeviceLive(
  deviceId: string,
  onData: (device: DeviceRecord | null) => void,
  onError: (err: unknown) => void
): () => void {
  const ref = doc(db, DEVICES_COL, deviceId);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData(null);
      } else {
        onData(mapDevice(snap.id, snap.data() as Record<string, unknown>));
      }
    },
    (error) => {
      onError(error);
    }
  );
}

export async function saveDevice(params: {
  deviceId: string;
  deviceName: string;
  platform: string;
  model: string;
  subscriptionId: string | null;
  status: DeviceStatus;
  expiresAt: string;
  blockReason: string;
  isNew: boolean;
}): Promise<void> {
  const deviceId = params.deviceId
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, MAX_LEN.id);
  if (!deviceId) throw new Error('معرف الجهاز غير صالح.');

  const path = `${DEVICES_COL}/${deviceId}`;
  try {
    const cleanSubId = params.subscriptionId?.trim() || null;
    const payload = {
      deviceName: params.deviceName.trim().slice(0, MAX_LEN.name),
      platform: params.platform.trim().slice(0, MAX_LEN.platform) || 'Android TV',
      model: params.model.trim().slice(0, MAX_LEN.model) || 'Generic',
      subscriptionId: cleanSubId,
      status: params.status,
      expiresAt: params.expiresAt.slice(0, 64),
      blockReason: params.blockReason.trim().slice(0, MAX_LEN.reason),
      lastSeenAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    };

    if (params.isNew) {
      await setDoc(doc(db, DEVICES_COL, deviceId), {
        deviceId,
        ...payload,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, DEVICES_COL, deviceId), payload);
    }
    await bumpCatalogVersion().catch(() => undefined);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function quickUpdateDeviceAccess(params: {
  deviceId: string;
  status?: DeviceStatus;
  expiresAt?: string;
  blockReason?: string;
}): Promise<void> {
  const path = `${DEVICES_COL}/${params.deviceId}`;
  try {
    const patch: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (params.status !== undefined) patch.status = params.status;
    if (params.expiresAt !== undefined)
      patch.expiresAt = params.expiresAt.slice(0, 64);
    if (params.blockReason !== undefined)
      patch.blockReason = params.blockReason.trim().slice(0, MAX_LEN.reason);

    await updateDoc(doc(db, DEVICES_COL, params.deviceId), patch);
    await bumpCatalogVersion().catch(() => undefined);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteDevice(deviceId: string): Promise<void> {
  const path = `${DEVICES_COL}/${deviceId}`;
  try {
    await deleteDoc(doc(db, DEVICES_COL, deviceId));
    await bumpCatalogVersion().catch(() => undefined);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
