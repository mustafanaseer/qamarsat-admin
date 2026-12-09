import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { FULL_PERMISSIONS, MAX_LEN, SUPER_ADMIN_EMAIL } from '../domain/constants';
import { isSuperAdminEmail, normalizeEmail } from '../domain/rbac';
import type { AdminPermissions, AdminRecord, AdminRole } from '../domain/types';
import {
  OperationType,
  db,
  handleFirestoreError,
  toIsoString,
} from './firebase';

const ADMINS_COL = 'admins';

function mapAdminDoc(id: string, data: Record<string, unknown>): AdminRecord {
  const email = normalizeEmail(String(data.email || id));
  const isSuper = isSuperAdminEmail(email) || data.role === 'super_admin';
  const rawPerms = (data.permissions || {}) as Partial<AdminPermissions>;

  return {
    id,
    email,
    role: isSuper ? 'super_admin' : ((data.role as AdminRole) || 'editor'),
    permissions: isSuper
      ? { ...FULL_PERMISSIONS }
      : {
          servers: Boolean(rawPerms.servers),
          channels: Boolean(rawPerms.channels),
          devices: Boolean(rawPerms.devices),
          subscriptions: Boolean(rawPerms.subscriptions),
          logs: Boolean(rawPerms.logs),
          admins: Boolean(rawPerms.admins),
        },
    isActive: isSuper ? true : Boolean(data.isActive),
    addedBy: String(data.addedBy || SUPER_ADMIN_EMAIL),
    createdAt: toIsoString(data.createdAt, new Date().toISOString()),
    updatedAt: toIsoString(data.updatedAt, new Date().toISOString()),
  };
}

export async function ensureSuperAdminRecord(): Promise<AdminRecord> {
  const path = `${ADMINS_COL}/${SUPER_ADMIN_EMAIL}`;
  const ref = doc(db, ADMINS_COL, SUPER_ADMIN_EMAIL);

  let snap;
  try {
    try {
      snap = await getDocFromServer(ref);
    } catch (serverErr) {
      if (
        serverErr instanceof Error &&
        serverErr.message.includes('the client is offline')
      ) {
        snap = await getDoc(ref);
      } else {
        throw serverErr;
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }

  if (snap.exists()) {
    return mapAdminDoc(SUPER_ADMIN_EMAIL, snap.data() as Record<string, unknown>);
  }

  try {
    await setDoc(ref, {
      email: SUPER_ADMIN_EMAIL,
      role: 'super_admin',
      permissions: { ...FULL_PERMISSIONS },
      isActive: true,
      addedBy: 'system',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return {
      id: SUPER_ADMIN_EMAIL,
      email: SUPER_ADMIN_EMAIL,
      role: 'super_admin',
      permissions: { ...FULL_PERMISSIONS },
      isActive: true,
      addedBy: 'system',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function fetchAuthorizedAdmin(
  emailInput: string
): Promise<AdminRecord | null> {
  const email = normalizeEmail(emailInput);
  if (!email) return null;

  if (isSuperAdminEmail(email)) {
    return ensureSuperAdminRecord();
  }

  const path = `${ADMINS_COL}/${email}`;
  const ref = doc(db, ADMINS_COL, email);
  try {
    let snap;
    try {
      snap = await getDocFromServer(ref);
    } catch (serverErr) {
      if (
        serverErr instanceof Error &&
        serverErr.message.includes('the client is offline')
      ) {
        snap = await getDoc(ref);
      } else {
        throw serverErr;
      }
    }
    if (!snap.exists()) return null;
    const record = mapAdminDoc(snap.id, snap.data() as Record<string, unknown>);
    return record;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function listAdmins(): Promise<AdminRecord[]> {
  try {
    const q = query(
      collection(db, ADMINS_COL),
      orderBy('email'),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) =>
      mapAdminDoc(d.id, d.data() as Record<string, unknown>)
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, ADMINS_COL);
  }
}

export async function createOrUpdateAdmin(params: {
  email: string;
  role: Exclude<AdminRole, 'super_admin'>;
  permissions: AdminPermissions;
  isActive: boolean;
  actorEmail: string;
  isNew: boolean;
}): Promise<void> {
  const email = normalizeEmail(params.email).slice(0, MAX_LEN.email);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('يرجى إدخال بريد إلكتروني صحيح.');
  }
  if (isSuperAdminEmail(email)) {
    throw new Error('لا يمكن تعديل أو تقييد صلاحيات المسؤول الأعلى للنظام.');
  }

  const path = `${ADMINS_COL}/${email}`;
  try {
    const ref = doc(db, ADMINS_COL, email);
    const cleanPermissions: AdminPermissions = {
      servers: Boolean(params.permissions.servers),
      channels: Boolean(params.permissions.channels),
      devices: Boolean(params.permissions.devices),
      subscriptions: Boolean(params.permissions.subscriptions),
      logs: Boolean(params.permissions.logs),
      admins: Boolean(params.permissions.admins),
    };

    if (params.isNew) {
      await setDoc(ref, {
        email,
        role: params.role,
        permissions: cleanPermissions,
        isActive: params.isActive,
        addedBy: normalizeEmail(params.actorEmail).slice(0, MAX_LEN.email),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        role: params.role,
        permissions: cleanPermissions,
        isActive: params.isActive,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function toggleAdminStatus(
  emailInput: string,
  nextActive: boolean
): Promise<void> {
  const email = normalizeEmail(emailInput);
  if (isSuperAdminEmail(email)) {
    throw new Error('لا يمكن تعطيل حساب المسؤول الأعلى.');
  }
  const path = `${ADMINS_COL}/${email}`;
  try {
    await updateDoc(doc(db, ADMINS_COL, email), {
      isActive: nextActive,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function removeAdmin(emailInput: string): Promise<void> {
  const email = normalizeEmail(emailInput);
  if (isSuperAdminEmail(email)) {
    throw new Error('لا يمكن حذف المسؤول الأعلى من النظام.');
  }
  const path = `${ADMINS_COL}/${email}`;
  try {
    await deleteDoc(doc(db, ADMINS_COL, email));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
