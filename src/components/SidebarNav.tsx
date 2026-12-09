import React from 'react';
import {
  Activity,
  Code2,
  Server,
  Shield,
  Smartphone,
  Tv,
  X,
} from 'lucide-react';
import type { AdminPermissions, AdminRecord } from '../domain/types';
import { hasPermission } from '../domain/rbac';

export type DashboardSectionId =
  | 'servers'
  | 'channels'
  | 'devices'
  | 'logs'
  | 'admins'
  | 'manifest';

interface NavItem {
  id: DashboardSectionId;
  label: string;
  permission?: keyof AdminPermissions;
  icon: React.FC<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'servers', label: 'إدارة السيرفرات', permission: 'servers', icon: Server },
  { id: 'channels', label: 'القنوات والبدائل', permission: 'channels', icon: Tv },
  { id: 'devices', label: 'الأجهزة والاشتراكات', permission: 'devices', icon: Smartphone },
  { id: 'logs', label: 'مراقبة الأعطال', permission: 'logs', icon: Activity },
  { id: 'admins', label: 'إدارة المسؤولين', permission: 'admins', icon: Shield },
  { id: 'manifest', label: 'مخرجات التكامل JSON', icon: Code2 },
];

interface SidebarNavProps {
  activeSection: DashboardSectionId;
  onSelectSection: (id: DashboardSectionId) => void;
  admin: AdminRecord;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export const SidebarNav: React.FC<SidebarNavProps> = ({
  activeSection,
  onSelectSection,
  admin,
  mobileOpen,
  onCloseMobile,
}) => {
  const visibleItems = NAV_ITEMS.filter(
    (item) => !item.permission || hasPermission(admin, item.permission)
  );

  const navContent = (
    <div className="flex flex-col h-full bg-white border-l border-slate-200 w-64 shrink-0">
      <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
        <span className="text-base font-bold text-slate-900 whitespace-nowrap shrink-0">
          StreamCore Admin
        </span>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="إغلاق القائمة"
          className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900 rounded-md cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav aria-label="أقسام لوحة التحكم" className="flex-1 p-3 space-y-1 overflow-y-auto">
        {visibleItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                active
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-200 text-xs text-slate-500 space-y-1">
        <div className="font-medium text-slate-700 truncate" dir="ltr">
          {admin.email}
        </div>
        <div>
          {admin.role === 'super_admin'
            ? 'المسؤول الأعلى (صلاحية مطلقة)'
            : admin.role === 'admin'
              ? 'مسؤول نظام'
              : 'محرر محتوى'}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0">{navContent}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="relative z-10">{navContent}</div>
          <div
            className="flex-1 bg-slate-900/40"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
        </div>
      )}
    </>
  );
};
