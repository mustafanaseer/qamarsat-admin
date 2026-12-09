import React, { useState } from 'react';
import { Check, Copy, LogOut, Menu } from 'lucide-react';
import { DIRECT_ADMIN_PATH } from '../domain/constants';
import type { DashboardSectionId } from './SidebarNav';

const SECTION_TITLES: Record<DashboardSectionId, string> = {
  servers: 'إدارة السيرفرات والمزامنة',
  channels: 'إدارة القنوات وتوحيد البدائل',
  devices: 'إدارة الأجهزة والاشتراكات والفصل اللحظي',
  logs: 'مراقبة الأعطال وسجل البدائل',
  admins: 'إدارة المسؤولين والصلاحيات',
  manifest: 'مخرجات التكامل مع التطبيق (JSON)',
};

interface HeaderBarProps {
  activeSection: DashboardSectionId;
  onOpenMobileNav: () => void;
  onSignOut: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  activeSection,
  onOpenMobileNav,
  onSignOut,
}) => {
  const [copied, setCopied] = useState(false);
  const directUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${DIRECT_ADMIN_PATH}`
      : DIRECT_ADMIN_PATH;

  const copyDirectUrl = async () => {
    try {
      await navigator.clipboard.writeText(directUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <header className="h-16 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4 shrink-0">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileNav}
          aria-label="فتح قائمة الأقسام"
          className="lg:hidden p-2 text-slate-600 hover:text-slate-900 rounded-lg border border-slate-200 cursor-pointer"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-2 text-sm min-w-0">
          <span className="text-slate-400 hidden sm:inline whitespace-nowrap">
            لوحة التحكم
          </span>
          <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
            /
          </span>
          <h1 className="font-semibold text-slate-900 truncate">
            {SECTION_TITLES[activeSection]}
          </h1>
        </div>
      </div>

      <div className="flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={copyDirectUrl}
          className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-600" />
              <span>تم نسخ رابط الدخول</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5 text-slate-500" />
              <span>نسخ رابط اللوحة المباشر</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onSignOut}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 hover:text-red-700 hover:bg-red-50 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>خروج</span>
        </button>
      </div>
    </header>
  );
};
