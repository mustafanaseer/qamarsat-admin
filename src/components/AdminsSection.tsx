import React, { useEffect, useRef, useState } from 'react';
import { Crown, Plus, Trash2 } from 'lucide-react';
import {
  DEFAULT_ADMIN_PERMISSIONS,
  DEFAULT_EDITOR_PERMISSIONS,
  SUPER_ADMIN_EMAIL,
} from '../domain/constants';
import { isSuperAdminEmail } from '../domain/rbac';
import type { AdminPermissions, AdminRecord } from '../domain/types';
import {
  createOrUpdateAdmin,
  listAdmins,
  removeAdmin,
  toggleAdminStatus,
} from '../services/adminService';

const PERM_LABELS: Array<{ key: keyof AdminPermissions; label: string }> = [
  { key: 'servers', label: 'إدارة السيرفرات' },
  { key: 'channels', label: 'القنوات والبدائل' },
  { key: 'devices', label: 'الأجهزة' },
  { key: 'subscriptions', label: 'الاشتراكات' },
  { key: 'logs', label: 'مراقبة الأعطال' },
  { key: 'admins', label: 'إدارة المسؤولين' },
];

export const AdminsSection: React.FC<{ currentAdmin: AdminRecord }> = ({
  currentAdmin,
}) => {
  const [admins, setAdmins] = useState<AdminRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [showModal, setShowModal] = useState(false);
  const [isNew, setIsNew] = useState(true);
  const [formEmail, setFormEmail] = useState('');
  const [formRole, setFormRole] = useState<'admin' | 'editor'>('admin');
  const [formPerms, setFormPerms] = useState<AdminPermissions>({
    ...DEFAULT_ADMIN_PERMISSIONS,
  });
  const [formActive, setFormActive] = useState(true);
  const [saving, setSaving] = useState(false);

  const sessionRef = useRef(0);

  const loadAdmins = async () => {
    const reqId = ++sessionRef.current;
    setLoading(true);
    setError(null);
    try {
      const rows = await listAdmins();
      if (reqId !== sessionRef.current) return;
      setAdmins(rows);
    } catch (err) {
      if (reqId !== sessionRef.current) return;
      setError(err instanceof Error ? err.message : 'تعذر تحميل قائمة المسؤولين.');
    } finally {
      if (reqId === sessionRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void loadAdmins();
  }, []);

  const openCreateModal = () => {
    setIsNew(true);
    setFormEmail('');
    setFormRole('admin');
    setFormPerms({ ...DEFAULT_ADMIN_PERMISSIONS });
    setFormActive(true);
    setShowModal(true);
  };

  const openEditModal = (adm: AdminRecord) => {
    if (isSuperAdminEmail(adm.email)) return;
    setIsNew(false);
    setFormEmail(adm.email);
    setFormRole(adm.role === 'editor' ? 'editor' : 'admin');
    setFormPerms({ ...adm.permissions });
    setFormActive(adm.isActive);
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      await createOrUpdateAdmin({
        email: formEmail,
        role: formRole,
        permissions: formPerms,
        isActive: formActive,
        actorEmail: currentAdmin.email,
        isNew,
      });
      setShowModal(false);
      await loadAdmins();
      setFeedback(
        isNew
          ? `تمت إضافة المسؤول ${formEmail} بنجاح.`
          : `تم تحديث صلاحيات ${formEmail}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ بيانات المسؤول.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (adm: AdminRecord) => {
    setError(null);
    try {
      await toggleAdminStatus(adm.email, !adm.isActive);
      await loadAdmins();
      setFeedback(
        adm.isActive
          ? `تم تعطيل المسؤول ${adm.email}.`
          : `تم تفعيل المسؤول ${adm.email}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تغيير الحالة.');
    }
  };

  const handleDelete = async (adm: AdminRecord) => {
    setError(null);
    try {
      await removeAdmin(adm.email);
      await loadAdmins();
      setFeedback(`تمت إزالة ${adm.email} من قائمة المسؤولين.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إزالة المسؤول.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            إدارة المسؤولين والصلاحيات (Admins)
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            إضافة مسؤولين عبر البريد الإلكتروني وتخصيص صلاحيات الأقسام، مع حماية
            مطلقة لحساب المالك الأعلى{' '}
            <span dir="ltr" className="font-mono text-slate-800">
              {SUPER_ADMIN_EMAIL}
            </span>
            .
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white rounded-lg cursor-pointer whitespace-nowrap"
        >
          <Plus className="w-4 h-4" />
          <span>إضافة مسؤول جديد</span>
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

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2].map((i) => (
              <div key={i} className="h-12 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">البريد الإلكتروني</th>
                  <th className="py-3 px-4">الدور</th>
                  <th className="py-3 px-4">الصلاحيات الممنوحة</th>
                  <th className="py-3 px-4">الحالة</th>
                  <th className="py-3 px-4">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {admins.map((adm) => {
                  const isOwner = isSuperAdminEmail(adm.email);
                  const activePerms = PERM_LABELS.filter(
                    (p) => adm.permissions[p.key]
                  ).map((p) => p.label);

                  return (
                    <tr key={adm.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2 font-mono text-xs text-slate-900">
                          {isOwner && (
                            <Crown className="w-4 h-4 text-amber-600 shrink-0" />
                          )}
                          <span dir="ltr">{adm.email}</span>
                        </div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          أضيف بواسطة: <span dir="ltr">{adm.addedBy}</span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-xs font-medium text-slate-800">
                        {isOwner
                          ? 'المسؤول الأعلى (Super Admin)'
                          : adm.role === 'admin'
                            ? 'مسؤول (Admin)'
                            : 'محرر (Editor)'}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600">
                        {isOwner
                          ? 'كافة الصلاحيات المطلقة (غير قابلة للسحب)'
                          : activePerms.length > 0
                            ? activePerms.join(' · ')
                            : 'بدون صلاحيات'}
                      </td>
                      <td className="py-3.5 px-4 text-xs font-medium">
                        {adm.isActive ? (
                          <span className="text-emerald-700">نشط</span>
                        ) : (
                          <span className="text-red-700">معطّل</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        {isOwner ? (
                          <span className="text-xs text-slate-400">
                            محمي بالنظام
                          </span>
                        ) : (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openEditModal(adm)}
                              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                            >
                              تعديل
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggle(adm)}
                              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md cursor-pointer"
                            >
                              {adm.isActive ? 'تعطيل' : 'تفعيل'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(adm)}
                              aria-label={`إزالة ${adm.email}`}
                              className="p-1.5 text-slate-400 hover:text-red-600 rounded cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">
              {isNew ? 'إضافة مسؤول جديد' : 'تعديل صلاحيات المسؤول'}
            </h3>
            <form onSubmit={handleSave} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  البريد الإلكتروني (Google Account)
                </label>
                <input
                  type="email"
                  dir="ltr"
                  required
                  disabled={!isNew}
                  placeholder="admin@example.com"
                  value={formEmail}
                  onChange={(e) => setFormEmail(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg disabled:bg-slate-50"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  المستوى الإداري
                </label>
                <select
                  value={formRole}
                  onChange={(e) => {
                    const nextRole = e.target.value as 'admin' | 'editor';
                    setFormRole(nextRole);
                    setFormPerms(
                      nextRole === 'admin'
                        ? { ...DEFAULT_ADMIN_PERMISSIONS }
                        : { ...DEFAULT_EDITOR_PERMISSIONS }
                    );
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  <option value="admin">مسؤول كامل الأقسام (Admin)</option>
                  <option value="editor">محرر بصلاحيات مخصصة (Editor)</option>
                </select>
              </div>

              <div className="space-y-2">
                <span className="block text-xs font-medium text-slate-700">
                  الصلاحيات التفصيلية
                </span>
                <div className="grid grid-cols-2 gap-2.5 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                  {PERM_LABELS.map((item) => (
                    <label
                      key={item.key}
                      className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={formPerms[item.key]}
                        onChange={(e) =>
                          setFormPerms({
                            ...formPerms,
                            [item.key]: e.target.checked,
                          })
                        }
                      />
                      <span>{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <label className="flex items-center gap-2 text-sm text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formActive}
                  onChange={(e) => setFormActive(e.target.checked)}
                />
                <span>الحساب مفعل حالياً</span>
              </label>

              <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
                >
                  {saving ? 'جاري الحفظ...' : 'حفظ المسؤول'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
