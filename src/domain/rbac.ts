import { FULL_PERMISSIONS, SUPER_ADMIN_EMAIL } from './constants';
import type { AdminPermissions, AdminRecord } from './types';

export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? '').trim().toLowerCase();
}

export function isSuperAdminEmail(email: string | null | undefined): boolean {
  return normalizeEmail(email) === SUPER_ADMIN_EMAIL;
}

export function getEffectivePermissions(
  admin: AdminRecord | null | undefined
): AdminPermissions {
  if (!admin) {
    return {
      servers: false,
      channels: false,
      devices: false,
      subscriptions: false,
      logs: false,
      admins: false,
    };
  }
  if (isSuperAdminEmail(admin.email) || admin.role === 'super_admin') {
    return { ...FULL_PERMISSIONS };
  }
  if (!admin.isActive) {
    return {
      servers: false,
      channels: false,
      devices: false,
      subscriptions: false,
      logs: false,
      admins: false,
    };
  }
  return admin.permissions;
}

export function hasPermission(
  admin: AdminRecord | null | undefined,
  key: keyof AdminPermissions
): boolean {
  return Boolean(getEffectivePermissions(admin)[key]);
}

export function canModifyAdminTarget(
  actor: AdminRecord | null | undefined,
  targetEmail: string
): boolean {
  if (!actor || !actor.isActive) return false;
  if (isSuperAdminEmail(targetEmail)) {
    // Super admin cannot be deleted, disabled, or downgraded by anyone
    return false;
  }
  return isSuperAdminEmail(actor.email) || hasPermission(actor, 'admins');
}
