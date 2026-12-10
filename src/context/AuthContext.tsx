import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import type { AuthUser, LoginPayload, UserRole } from '../types/auth';
import { authService } from '../services/authService';
import { apiClient } from '../services/apiClient';
import { disableWebPush, syncWebPushSubscription } from '../services/webPushService';
import { clearAllAppCaches } from '../utils/cacheBus';
import { readAuthHint } from '../utils/authHint';
import {
  companySwitchNavigationUrl,
  isWorklaneHost,
  resolveWorklaneHostAction,
  worklaneCompanyHostRedirectUrl,
} from '../utils/worklaneHost';
import { resolvePostLoginDestination } from '../utils/taskShareFormat';

/** Back-off between /auth/me retries while the server wakes up (about 67 s plus request time). */
/** Longest the startup spinner may show while the server is slow. */
export const BOOTSTRAP_MAX_WAIT_MS = 35_000;
export const BOOTSTRAP_RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 30_000];

/** Branding shown while a company switch is in flight (taken from user.companies, so it is instant). */
export interface PendingBrand {
  id: string;
  name?: string | null;
  display_name?: string | null;
  brand_name?: string | null;
  logo_url?: string | null;
  accent_color?: string | null;
  slug?: string | null;
}

/** One id per tab: BroadcastChannel also delivers to other channel objects in the SAME tab. */
export const TAB_ID = `tab_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
export const COMPANY_SWITCH_CHANNEL = 'reamarc_company_switch';

/** True only for a switch announced by a different tab. */
export function isForeignSwitchMessage(data: any, tabId: string = TAB_ID): boolean {
  return data?.type === 'company_switched' && data?.from !== tabId;
}

function preloadImage(url: string | null | undefined, timeoutMs = 1500): Promise<void> {
  if (!url || typeof Image === 'undefined') return Promise.resolve();
  return new Promise((resolve) => {
    const img = new Image();
    const done = () => resolve();
    const t = setTimeout(done, timeoutMs);
    img.onload = img.onerror = () => {
      clearTimeout(t);
      done();
    };
    img.src = url;
  });
}

interface AuthContextType {
  user: AuthUser | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  pendingBrand: PendingBrand | null;
  role: UserRole;
  activeWorkspaceId: string | null;
  setActiveWorkspaceId: (id: string | null) => void;
  login: (payload: LoginPayload) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  switchCompany: (companyId: string) => Promise<void>;
  updateUser: (updated: Partial<AuthUser> | AuthUser) => void;
  openAuthModal: (mode?: 'login' | 'register') => void;
  closeAuthModal: () => void;
  isAuthModalOpen: boolean;
  authModalMode: 'login' | 'register';
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/** Keep login/upload avatar_url when getMe omits the field; honor an explicit null. */

/** Full-page navigate to active company subdomain on Worklane ( Domains share cookie). */
function redirectToWorklaneCompanyHost(userLike: {
  company?: { slug?: string | null } | null;
  companies?: Array<{ id?: string; slug?: string | null }> | null;
  company_id?: string | null;
} | null | undefined, pathnameFallback = '/dashboard'): void {
  if (typeof window === 'undefined' || !userLike) return;
  if (!isWorklaneHost(window.location.hostname)) return;
  const fromList = (userLike.companies || []).find((c) => c.id === userLike.company_id);
  const slug =
    (userLike.company && userLike.company.slug) ||
    (fromList && fromList.slug) ||
    null;
  const path =
    window.location.pathname && window.location.pathname !== '/'
      ? window.location.pathname
      : pathnameFallback;
  const url = worklaneCompanyHostRedirectUrl(
    window.location.hostname,
    slug,
    path,
    window.location.search,
    window.location.hash,
  );
  if (url) {
    window.location.replace(url);
  }
}

export function keepAvatarUrl<T extends { avatar_url?: string | null }>(
  previous: T | null | undefined,
  next: T,
): T {
  if (next.avatar_url === undefined && previous && previous.avatar_url !== undefined) {
    return { ...next, avatar_url: previous.avatar_url };
  }
  return next;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [pendingBrand, setPendingBrand] = useState<PendingBrand | null>(null);
  /** True while we are about to hard-navigate after login/switch/apex redirect — blocks host ping-pong. */
  const navigatingAwayRef = useRef(false);
  const userRef = useRef<AuthUser | null>(null);
  userRef.current = user;
  const [activeWorkspaceId, setActiveWorkspaceIdState] = useState<string | null>(() => {
    return localStorage.getItem('reamarc_active_workspace_id') || 'ws-main';
  });
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register'>('login');

  const setActiveWorkspaceId = useCallback((id: string | null) => {
    setActiveWorkspaceIdState(id);
    if (id) {
      localStorage.setItem('reamarc_active_workspace_id', id);
      apiClient.setWorkspaceId(id);
    } else {
      localStorage.removeItem('reamarc_active_workspace_id');
      apiClient.setWorkspaceId(null);
    }
  }, []);

  useEffect(() => {
    if (activeWorkspaceId) {
      apiClient.setWorkspaceId(activeWorkspaceId);
    }
  }, [activeWorkspaceId]);

  const openAuthModal = useCallback((mode: 'login' | 'register' = 'login') => {
    setAuthModalMode(mode);
    setIsAuthModalOpen(true);
  }, []);

  const closeAuthModal = useCallback(() => {
    setIsAuthModalOpen(false);
  }, []);

  const clearStaleAuthStorage = useCallback(() => {
    apiClient.setWorkspaceId(null);
    try {
      localStorage.removeItem('reamarc_active_workspace_id');
      sessionStorage.removeItem('reamarc_active_workspace_id');
      localStorage.removeItem('reamarc_selected_workspace_id');
      sessionStorage.removeItem('reamarc_selected_workspace_id');
      localStorage.removeItem('reamarc_impersonation_token');
      sessionStorage.removeItem('reamarc_impersonation_token');
      localStorage.removeItem('reamarc_token');
      sessionStorage.removeItem('reamarc_token');
    } catch {
      // storage blocked: ignore
    }
  }, []);

  const bootstrapRetryingRef = useRef(false);

  const fetchCurrentUser = useCallback(async () => {
    setIsLoading(true);
    // Only a real 401/403 signs the user out. A slow or sleeping server
    // (timeout, network error, 5xx) is retried while the spinner stays up.
    const delays = BOOTSTRAP_RETRY_DELAYS_MS;
    bootstrapRetryingRef.current = true;
    try {
      for (let attempt = 0; ; attempt += 1) {
        try {
          // Signed out explicitly last time: the refresh cookie is gone, skip the retry.
          const currentUser = await authService.getMe({ skipRefresh: attempt === 0 && readAuthHint() === 'signed-out' });
          const normalized = currentUser?.impersonating
            ? { ...currentUser, impersonating: false, read_only: false }
            : currentUser;
          setUser((prev) => keepAvatarUrl(prev, normalized));
          return;
        } catch (err) {
          const status = (err as { status?: number } | null)?.status;
          if (status === 401 || status === 403 || attempt >= delays.length) {
            setUser(null);
            if (status === 401 || status === 403) clearStaleAuthStorage();
            return;
          }
          await new Promise((r) => window.setTimeout(r, delays[attempt]));
        }
      }
    } finally {
      bootstrapRetryingRef.current = false;
      setIsLoading(false);
    }
  }, [clearStaleAuthStorage]);

  useEffect(() => {
    apiClient.setOnUnauthorized(() => {
      apiClient.setToken(null);
      setUser(null);
    });

    fetchCurrentUser();
  }, [fetchCurrentUser]);

  useEffect(() => {
    const safety = window.setTimeout(() => {
      if (bootstrapRetryingRef.current) return;
      setIsLoading((still) => (still ? false : still));
    }, 12_000);
    // Hard cap: never spin longer than this. Cookies are kept and retries continue,
    // so the app comes back by itself if the server answers later.
    const cap = window.setTimeout(() => {
      setIsLoading((still) => (still ? false : still));
    }, BOOTSTRAP_MAX_WAIT_MS);
    return () => {
      window.clearTimeout(safety);
      window.clearTimeout(cap);
    };
  }, []);

  useEffect(() => {
    if (!user?.id || user.role === 'client') return;
    void syncWebPushSubscription();
  }, [user?.id, user?.role]);

  const lastUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    const currentId = user?.id || null;
    if (lastUserIdRef.current && lastUserIdRef.current !== currentId) {
      clearAllAppCaches();
    }
    lastUserIdRef.current = currentId;
  }, [user?.id]);

  const login = async (payload: LoginPayload) => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('reamarc_impersonation_token');
      sessionStorage.removeItem('reamarc_impersonation_token');
    }
    const res = await authService.login(payload);
    // Session is established via HttpOnly cookies; do not store JWTs in localStorage.
    apiClient.setToken(null);
    const role = res.user?.role;
    const postLogin =
      typeof window !== 'undefined'
        ? resolvePostLoginDestination(window.location.pathname, window.location.search, role)
        : resolvePostLoginDestination('', '', role);
    if (typeof window !== 'undefined') {
      localStorage.removeItem('reamarc_impersonation_token');
      sessionStorage.removeItem('reamarc_impersonation_token');
      localStorage.setItem('reamarc_active_view', postLogin.activeView);
      if (!postLogin.preserveCurrentUrl) {
        window.history.replaceState(null, '', postLogin.fallbackPath);
      }
    }
    // Cookie domain moved to vercel.app with the same-origin rewrite — one fresh
    // login is required. Keep the login payload even if a parallel 401 refresh
    // races, so the screen does not bounce back to the form.
    setUser(res.user);
    let finalUser = res.user;
    try {
      const currentUser = await authService.getMe();
      setUser((prev) => keepAvatarUrl(prev, currentUser));
      finalUser = currentUser;
    } catch {
      setUser(res.user);
    }
    setIsLoading(false);
    closeAuthModal();
    // Apex login → https://<slug>.oneworklane.com ( Domains cookie; vercel.app untouched).
    if (typeof window !== 'undefined' && isWorklaneHost(window.location.hostname)) {
      navigatingAwayRef.current = true;
    }
    redirectToWorklaneCompanyHost(finalUser, postLogin.fallbackPath);
  };

  const logout = async () => {
    // Never cross-host on sign-out: stay on the current Worklane host (dataviz stays
    // dataviz login; apex stays apex). Clear path/query so no company slug leaks into the URL.
    navigatingAwayRef.current = false;
    if (user && user.role !== 'client') {
      await disableWebPush();
    }
    try {
      await authService.logout();
    } catch {
      // Ignore network errors on logout
    } finally {
      clearAllAppCaches();
      apiClient.setToken(null);
      setPendingBrand(null);
      setUser(null);
      if (typeof window !== 'undefined') {
        localStorage.removeItem('reamarc_token');
        localStorage.removeItem('reamarc_impersonation_token');
        sessionStorage.removeItem('reamarc_impersonation_token');
        localStorage.removeItem('reamarc_active_view');
        localStorage.removeItem('reamarc_last_brand');
        delete (window as any).__reamarc_module_disabled_toast;
        // Do NOT clear reamarc-theme — browser theme must survive sign-out for login/loader.
        // One navigation to this host's login AFTER the logout response (cookies cleared).
        const loginUrl = `${window.location.origin}/login`;
        window.location.replace(loginUrl);
      }
    }
  };

  const refreshUser = useCallback(async () => {
    try {
      const currentUser = await authService.getMe();
      setUser((prev) => keepAvatarUrl(prev, currentUser));
    } catch {
      // Keep existing session if a background refresh fails
    }
  }, []);

  const updateUser = useCallback((updated: Partial<AuthUser> | AuthUser) => {
    setUser((prev) => (prev ? { ...prev, ...updated } : (updated as AuthUser)));
  }, []);

  const switchCompany = useCallback(async (companyId: string) => {
    const target = userRef.current?.companies?.find((c) => c.id === companyId);
    setPendingBrand(target ? { ...target, id: companyId } : { id: companyId });
    setIsLoading(true);
    // Suspend host-routing so we never switchCompany(back) while still on the old host.
    navigatingAwayRef.current = true;
    try {
      const res = await authService.switchCompany(companyId);
      clearAllAppCaches();

      if (typeof window !== 'undefined') {
        delete (window as any).__reamarc_module_disabled_toast;
        try {
          const toRemove: string[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (
              key &&
              (key.startsWith('cache_') ||
                key.startsWith('cc_') ||
                key.startsWith('dash_') ||
                key.startsWith('reamarc_cache_'))
            ) {
              toRemove.push(key);
            }
          }
          toRemove.forEach((k) => localStorage.removeItem(k));
          localStorage.setItem('reamarc_active_view', 'dashboard');
        } catch {}
      }

      // Notify other tabs to reload
      try {
        const channel = new BroadcastChannel(COMPANY_SWITCH_CHANNEL);
        channel.postMessage({ type: 'company_switched', companyId, from: TAB_ID });
        channel.close();
      } catch {}

      let finalUser: AuthUser | null = res.user;
      try {
        const fresh = await authService.getMe();
        finalUser = fresh;
      } catch {}

      const nextSlug =
        finalUser?.company?.slug ||
        (finalUser?.companies || []).find((c) => c.id === finalUser?.company_id)?.slug ||
        target?.slug ||
        null;

      if (typeof window !== 'undefined') {
        const navUrl = companySwitchNavigationUrl(
          window.location.hostname,
          nextSlug,
          '/dashboard',
          '',
          '',
        );
        if (navUrl) {
          // One hard navigation. Keep neutral loader up (do not clear pendingBrand /
          // isLoading / setUser) so the old host never paints the other brand.
          window.location.replace(navUrl);
          return;
        }
      }

      // Same host (vercel.app or already on target): apply user, then clear overlay.
      setUser(finalUser);
      await preloadImage(finalUser?.company?.logo_url);
      navigatingAwayRef.current = false;
      setIsLoading(false);
      setPendingBrand(null);
    } catch (err) {
      navigatingAwayRef.current = false;
      setIsLoading(false);
      setPendingBrand(null);
      throw err;
    }
  }, []);

  // Listen for company switch in other tabs
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(COMPANY_SWITCH_CHANNEL);
      channel.onmessage = (event) => {
        // Ignore our own announcement; reloading here caused the default-logo flash after a switch.
        if (isForeignSwitchMessage(event.data)) {
          clearAllAppCaches();
          window.location.reload();
        }
      };
    } catch {}
    return () => {
      try {
        channel?.close();
      } catch {}
    };
  }, []);

  // Auto-switch on URL ?switch=<companyId>
  useEffect(() => {
    if (!user) return;
    try {
      const params = new URLSearchParams(window.location.search);
      const targetCompany = params.get('switch');
      if (targetCompany && targetCompany !== user.company_id) {
        params.delete('switch');
        const newSearch = params.toString();
        const newUrl = `${window.location.pathname}${newSearch ? `?${newSearch}` : ''}`;
        window.history.replaceState(null, '', newUrl);
        void switchCompany(targetCompany);
      }
    } catch {}
  }, [user?.company_id, switchCompany]);

  // Worklane host routing ( Domains cookie carries session; vercel.app untouched).
  // Suspended while switchCompany / login is doing a single outbound navigation —
  // otherwise Reamarc→DataViz on reamarc host briefly sets user=DataViz and this
  // effect would switchCompany(Reamarc) again (brand flicker / redirect ping-pong).
  useEffect(() => {
    if (!user) return;
    if (navigatingAwayRef.current || pendingBrand) return;
    try {
      const action = resolveWorklaneHostAction(window.location.hostname, user, {
        suspend: navigatingAwayRef.current,
        pathname: window.location.pathname || '/dashboard',
        search: window.location.search,
        hash: window.location.hash,
      });
      if (action.type === 'none') return;
      if (action.type === 'redirect') {
        navigatingAwayRef.current = true;
        setIsLoading(true);
        window.location.replace(action.url);
        return;
      }
      if (action.type === 'switch') {
        void switchCompany(action.companyId);
      }
    } catch {}
  }, [user?.company_id, user?.companies, user?.company?.slug, switchCompany, pendingBrand]);

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: Boolean(user),
        isLoading,
        pendingBrand,
        role: user?.role || 'team_member',
        activeWorkspaceId,
        setActiveWorkspaceId,
        login,
        logout,
        refreshUser,
        switchCompany,
        updateUser,
        openAuthModal,
        closeAuthModal,
        isAuthModalOpen,
        authModalMode,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

