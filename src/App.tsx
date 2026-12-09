/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { DIRECT_ADMIN_PATH } from './domain/constants';
import { hasPermission } from './domain/rbac';
import type { AdminRecord } from './domain/types';
import { fetchAuthorizedAdmin } from './services/adminService';
import { auth, googleProvider } from './services/firebase';
import { AdminsSection } from './components/AdminsSection';
import { AuthGate } from './components/AuthGate';
import { ChannelsSection } from './components/ChannelsSection';
import { DevicesSubscriptionsSection } from './components/DevicesSubscriptionsSection';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FailoverLogsSection } from './components/FailoverLogsSection';
import { HeaderBar } from './components/HeaderBar';
import { IntegrationManifestSection } from './components/IntegrationManifestSection';
import { ServersSection } from './components/ServersSection';
import { type DashboardSectionId, SidebarNav } from './components/SidebarNav';

type AuthGateStatus =
  | 'loading'
  | 'unauthenticated'
  | 'unauthorized'
  | 'authorized'
  | 'error';

function firstAllowedSection(admin: AdminRecord): DashboardSectionId {
  if (hasPermission(admin, 'servers')) return 'servers';
  if (hasPermission(admin, 'channels')) return 'channels';
  if (hasPermission(admin, 'devices')) return 'devices';
  if (hasPermission(admin, 'logs')) return 'logs';
  if (hasPermission(admin, 'admins')) return 'admins';
  return 'manifest';
}

function DashboardApp() {
  const [authStatus, setAuthStatus] = useState<AuthGateStatus>('loading');
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [adminRecord, setAdminRecord] = useState<AdminRecord | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [activeSection, setActiveSection] =
    useState<DashboardSectionId>('servers');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Enforce Direct Admin URL (/admin) cleanly on entry
  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      window.location.pathname === '/'
    ) {
      window.history.replaceState(null, '', DIRECT_ADMIN_PATH);
    }
  }, []);

  const verifyCurrentUser = async (email: string | null) => {
    if (!email) {
      setAdminRecord(null);
      setAuthStatus('unauthenticated');
      return;
    }

    setAuthStatus('loading');
    setAuthError(null);
    try {
      if (auth.currentUser) {
        await auth.currentUser.getIdToken();
      }
      const record = await fetchAuthorizedAdmin(email);
      if (!record || !record.isActive) {
        setAdminRecord(null);
        setAuthStatus('unauthorized');
        return;
      }
      setAdminRecord(record);
      setActiveSection((prev) => {
        if (prev === 'servers' && !hasPermission(record, 'servers')) {
          return firstAllowedSection(record);
        }
        return prev;
      });
      setAuthStatus('authorized');
    } catch (err) {
      setAdminRecord(null);
      setAuthError(
        err instanceof Error
          ? err.message
          : 'حدث خطأ أثناء التحقق من صلاحيات المسؤول.'
      );
      setAuthStatus('error');
    }
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      const email = user?.email ?? null;
      setUserEmail(email);
      if (!user) {
        setAdminRecord(null);
        setAuthStatus('unauthenticated');
        return;
      }
      if (!user.emailVerified || !email) {
        setAdminRecord(null);
        setAuthStatus('unauthorized');
        return;
      }
      void verifyCurrentUser(email);
    });
    return () => unsub();
  }, []);

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'تعذر إتمام تسجيل الدخول بحساب Google.'
      );
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setAdminRecord(null);
    setAuthStatus('unauthenticated');
  };

  if (authStatus !== 'authorized' || !adminRecord) {
    return (
      <AuthGate
        status={authStatus === 'authorized' ? 'loading' : authStatus}
        userEmail={userEmail}
        errorMessage={authError}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        onRetry={() => verifyCurrentUser(userEmail)}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex">
      <SidebarNav
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        admin={adminRecord}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <HeaderBar
          activeSection={activeSection}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onSignOut={handleSignOut}
        />

        <main className="flex-1 p-4 lg:p-8 max-w-7xl w-full mx-auto">
          {activeSection === 'servers' && hasPermission(adminRecord, 'servers') && (
            <ServersSection />
          )}
          {activeSection === 'channels' &&
            hasPermission(adminRecord, 'channels') && <ChannelsSection />}
          {activeSection === 'devices' &&
            hasPermission(adminRecord, 'devices') && (
              <DevicesSubscriptionsSection
                canManageSubscriptions={hasPermission(
                  adminRecord,
                  'subscriptions'
                )}
              />
            )}
          {activeSection === 'logs' && hasPermission(adminRecord, 'logs') && (
            <FailoverLogsSection />
          )}
          {activeSection === 'admins' && hasPermission(adminRecord, 'admins') && (
            <AdminsSection currentAdmin={adminRecord} />
          )}
          {activeSection === 'manifest' && (
            <IntegrationManifestSection
              canReadServers={hasPermission(adminRecord, 'servers')}
            />
          )}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <DashboardApp />
    </ErrorBoundary>
  );
}
