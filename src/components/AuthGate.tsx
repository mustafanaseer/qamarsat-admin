import React, { useState } from 'react';
import {
  Check,
  Copy,
  Link2,
  LogIn,
  LogOut,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { DIRECT_ADMIN_PATH } from '../domain/constants';

interface AuthGateProps {
  status: 'loading' | 'unauthenticated' | 'unauthorized' | 'error';
  userEmail?: string | null;
  errorMessage?: string | null;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onRetry?: () => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  status,
  userEmail,
  errorMessage,
  onSignIn,
  onSignOut,
  onRetry,
}) => {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const directAdminUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${DIRECT_ADMIN_PATH}`
      : DIRECT_ADMIN_PATH;

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(directAdminUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const handleAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center p-6">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center justify-between mb-6 pb-5 border-b border-slate-100">
          <div>
            <p className="text-xs font-medium text-slate-500 mb-1">
              نظام إدارة القنوات والاشتراكات
            </p>
            <h1 className="text-xl font-bold text-slate-900">
              StreamCore Admin
            </h1>
          </div>
          <div className="w-10 h-10 rounded-lg bg-blue-50 text-blue-700 flex items-center justify-center">
            {status === 'unauthorized' || status === 'error' ? (
              <ShieldAlert className="w-5 h-5 text-red-600" />
            ) : (
              <ShieldCheck className="w-5 h-5" />
            )}
          </div>
        </div>

        {status === 'loading' && (
          <div className="py-8 text-center space-y-3">
            <RefreshCw className="w-6 h-6 text-blue-700 animate-spin mx-auto" />
            <p className="text-sm font-medium text-slate-700">
              جاري التحقق من جلسة المصادقة وصلاحيات المسؤول...
            </p>
          </div>
        )}

        {status === 'unauthenticated' && (
          <div className="space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900 mb-1.5">
                الدخول إلى لوحة التحكم
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed">
                سجّل الدخول عبر حساب Google المصرح له للوصول إلى إدارة السيرفرات
                والقنوات والأجهزة.
              </p>
            </div>

            {errorMessage && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
                {errorMessage}
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => handleAction(onSignIn)}
              className="w-full flex items-center justify-center gap-2.5 px-4 py-3 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              <span>
                {busy
                  ? 'جاري فتح نافذة الدخول...'
                  : 'تسجيل الدخول بحساب Google'}
              </span>
            </button>

            <div className="pt-4 border-t border-slate-100 space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span className="flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5" />
                  <span>الرابط المباشر للوحة التحكم</span>
                </span>
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-800 font-medium cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>تم النسخ</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>نسخ الرابط</span>
                    </>
                  )}
                </button>
              </div>
              <div
                dir="ltr"
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg font-mono text-xs text-slate-700 truncate"
              >
                {directAdminUrl}
              </div>
            </div>
          </div>
        )}

        {status === 'unauthorized' && (
          <div className="space-y-5">
            <div className="p-4 bg-red-50 border border-red-200 rounded-lg space-y-1.5">
              <h2 className="text-sm font-bold text-red-900">
                تم رفض الصلاحية — الحساب غير مصرح له
              </h2>
              <p className="text-xs text-red-800 leading-relaxed">
                الحساب المسجل حالياً (<span dir="ltr" className="font-mono">{userEmail}</span>) غير
                مدرج في قائمة المسؤولين النشطين أو تم تعطيل صلاحياته.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleAction(onSignIn)}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg transition-colors cursor-pointer"
              >
                <LogIn className="w-4 h-4" />
                <span>تبديل الحساب</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleAction(onSignOut)}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-sm font-medium rounded-lg transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>تسجيل الخروج</span>
              </button>
            </div>
          </div>
        )}

        {status === 'error' && (
          <div className="space-y-5">
            <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg space-y-1.5">
              <h2 className="text-sm font-bold text-amber-900">
                تعذر التحقق من الصلاحيات
              </h2>
              <p className="text-xs text-amber-800 leading-relaxed">
                {errorMessage || 'حدث خطأ أثناء الاتصال بقاعدة بيانات Firestore.'}
              </p>
            </div>
            <div className="flex gap-3">
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="flex-1 px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg transition-colors cursor-pointer"
                >
                  إعادة المحاولة
                </button>
              )}
              <button
                type="button"
                onClick={() => handleAction(onSignOut)}
                className="flex-1 px-4 py-2.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-sm font-medium rounded-lg transition-colors cursor-pointer"
              >
                تسجيل الخروج
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
