// lib/auth.ts - Real authentication against the FastAPI backend

import axios from 'axios';
import { API_BASE_URL } from './config';

const TOKEN_KEY = 'lumina_token';
const USER_KEY = 'lumina_user';

export interface User {
  id: number;
  email: string;
  username: string;
  created_at: string;
  firstName?: string;
  lastName?: string;
  createdAt: string; // alias of created_at, always populated by storeSession
}

interface AuthResult {
  success: boolean;
  error?: string;
  user?: User;
}

// Safe JSON parser
export const safeJsonParse = <T>(value: string | null, fallback: T): T => {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

// ---- Token / cached-user storage ----

export const getToken = (): string | null => {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(TOKEN_KEY);
};

export const getCurrentUser = (): User | null => {
  if (typeof window === 'undefined') return null;
  const data = localStorage.getItem(USER_KEY);
  return safeJsonParse<User | null>(data, null);
};

const storeSession = (token: string, user: User): User => {
  const enriched: User = { ...user, createdAt: user.created_at };
  if (typeof window !== 'undefined') {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(enriched));
  }
  return enriched;
};

export const isTokenValid = (token?: string | null): boolean => {
  const target = token !== undefined ? token : getToken();
  if (!target || typeof target !== 'string') return false;
  const parts = target.split('.');
  if (parts.length !== 3) return false;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const jsonStr =
      typeof window !== 'undefined' && typeof window.atob === 'function'
        ? window.atob(padded)
        : Buffer.from(padded, 'base64').toString('utf8');
    const payload = JSON.parse(jsonStr);
    if (typeof payload.exp === 'number') {
      // Treat as invalid if expired or expiring within 30 seconds
      return payload.exp * 1000 > Date.now() + 30000;
    }
    return true;
  } catch {
    return false;
  }
};

export const isAuthenticated = (): boolean => {
  return isTokenValid(getToken());
};

export const logout = () => {
  if (typeof window !== 'undefined') {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    import('next-auth/react').then(({ signOut }) => {
      signOut({ redirect: false });
    });
  }
};

export const formatAuthError = (detail: any, fallback: string = 'An error occurred'): string => {
  if (!detail) return fallback;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          if (item.msg) {
            const cleanMsg = item.msg.replace(/^Value error,\s*/i, '');
            const field = Array.isArray(item.loc) ? item.loc[item.loc.length - 1] : '';
            if (field && field !== 'body') {
              const fieldName = String(field).charAt(0).toUpperCase() + String(field).slice(1);
              return `${fieldName}: ${cleanMsg}`;
            }
            return cleanMsg;
          }
        }
        return JSON.stringify(item);
      })
      .join('. ');
  }
  if (typeof detail === 'object') {
    if (detail.msg) return String(detail.msg);
    if (detail.message) return String(detail.message);
    return JSON.stringify(detail);
  }
  return String(detail);
};

// ---- Real signup / login against the backend ----

export const signUp = async (
  username: string,
  email: string,
  password: string
): Promise<AuthResult> => {
  try {
    const response = await axios.post(`${API_BASE_URL}/api/auth/signup`, {
      username: username.trim(),
      email: email.trim().toLowerCase(),
      password,
    });
    const { access_token, user } = response.data;
    const enriched = storeSession(access_token, user);
    return { success: true, user: enriched };
  } catch (err: any) {
    const detail = err?.response?.data?.detail;
    return { success: false, error: formatAuthError(detail, 'Signup failed. Please try again.') };
  }
};

export const signIn = async (
  email: string,
  password: string
): Promise<AuthResult> => {
  try {
    const response = await axios.post(`${API_BASE_URL}/api/auth/login`, {
      email: email.trim().toLowerCase(),
      password,
    });
    const { access_token, user } = response.data;
    const enriched = storeSession(access_token, user);
    return { success: true, user: enriched };
  } catch (err: any) {
    const detail = err?.response?.data?.detail;
    return { success: false, error: formatAuthError(detail, 'Incorrect email or password') };
  }
};

// Aliases matching names used elsewhere in the app
export const login = signIn;
export const signup = signUp;

// ---- Secure OAuth sync with token verification & deduplication ----

let inFlightOAuthSync: Promise<AuthResult> | null = null;
let inFlightOAuthKey = '';

export const syncOAuthSession = async (
  provider: string,
  token: string,
  name?: string | null,
  email?: string | null
): Promise<AuthResult> => {
  const requestKey = `${provider}:${email || ''}:${token.slice(0, 16)}`;
  if (inFlightOAuthSync && inFlightOAuthKey === requestKey) {
    return inFlightOAuthSync;
  }

  const runSync = async (): Promise<AuthResult> => {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await axios.post(
          `${API_BASE_URL}/api/auth/oauth-login`,
          {
            provider,
            token,
            name: name?.trim() || undefined,
            email: email?.trim().toLowerCase() || undefined,
          },
          { timeout: 60000 }
        );
        const { access_token, user } = response.data;
        const enriched = storeSession(access_token, user);
        return { success: true, user: enriched };
      } catch (err: any) {
        const status = err?.response?.status;
        const isTransient =
          !err?.response ||
          err?.code === 'ECONNABORTED' ||
          [502, 503, 504].includes(status);

        if (isTransient && attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          continue;
        }

        const detail = err?.response?.data?.detail;
        return {
          success: false,
          error: formatAuthError(detail, 'Could not complete OAuth authentication.'),
        };
      }
    }
    return { success: false, error: 'Could not complete OAuth authentication.' };
  };

  inFlightOAuthKey = requestKey;
  inFlightOAuthSync = runSync().finally(() => {
    inFlightOAuthSync = null;
    inFlightOAuthKey = '';
  });

  return inFlightOAuthSync;
};

/**
 * Attempt to silently obtain a fresh backend JWT using an active NextAuth OAuth session.
 */
export const refreshAuthFromNextAuth = async (): Promise<boolean> => {
  if (typeof window === 'undefined') return false;
  try {
    const res = await fetch('/api/auth/session', { cache: 'no-store' });
    if (!res.ok) return false;
    const session = await res.json();
    const email = session?.user?.email;
    const providerToken = session?.providerToken || session?.id || '';
    const provider = session?.provider || 'google';
    if (!email || !providerToken) return false;

    const result = await syncOAuthSession(provider, providerToken, session?.user?.name, email);
    return result.success;
  } catch {
    return false;
  }
};

// ---- Settings Operations ----

export const initializeAuth = (): boolean => {
  return isAuthenticated();
};

export const getAllUsers = (): User[] => {
  const current = getCurrentUser();
  return current ? [current] : [];
};

export const updateUserProfile = async (
  userId: number,
  updates: Partial<User>
): Promise<AuthResult> => {
  try {
    const token = getToken();
    const response = await axios.put(
      `${API_BASE_URL}/api/settings/profile`,
      { username: updates.username?.trim(), email: updates.email?.trim().toLowerCase() },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const current = getCurrentUser();
    const updated: User = {
      ...(current as User),
      username: response.data.username,
      email: response.data.email,
    };
    if (typeof window !== 'undefined') {
      localStorage.setItem(USER_KEY, JSON.stringify(updated));
    }
    return { success: true, user: updated };
  } catch (err: any) {
    const detail = err?.response?.data?.detail;
    return { success: false, error: formatAuthError(detail, 'Failed to update profile') };
  }
};

export const changePassword = async (
  userId: number,
  currentPassword: string,
  newPassword: string
): Promise<AuthResult> => {
  try {
    const token = getToken();
    await axios.put(
      `${API_BASE_URL}/api/settings/password`,
      { current_password: currentPassword, new_password: newPassword },
      { headers: { Authorization: `Bearer ${token}` } }
    );
    return { success: true };
  } catch (err: any) {
    const detail = err?.response?.data?.detail;
    return { success: false, error: formatAuthError(detail, 'Failed to change password') };
  }
};

export const deleteAccount = async (
  userId: number,
  password?: string
): Promise<AuthResult> => {
  try {
    const token = getToken();
    await axios.delete(`${API_BASE_URL}/api/settings/account`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { password: password || undefined },
    });
    logout();
    return { success: true };
  } catch (err: any) {
    const detail = err?.response?.data?.detail;
    return { success: false, error: formatAuthError(detail, 'Failed to delete account') };
  }
};

export const validateEmail = (email: string): string | null => {
  const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!email || !email.trim()) return 'Email is required';
  if (!re.test(email.trim())) return 'Enter a valid email address';
  return null;
};

export const validatePassword = (password: string): string | null => {
  if (!password) return 'Password is required';
  if (password.length < 8) return 'Password must be at least 8 characters';
  if (password.length > 72) return 'Password must not exceed 72 characters';
  return null;
};

export const validateUsername = (username: string): string | null => {
  if (!username || !username.trim()) return 'Full Name / Username is required';
  if (username.trim().length < 3) return 'Must be at least 3 characters';
  if (username.trim().length > 50) return 'Must not exceed 50 characters';
  return null;
};

export const createDemoAccount = () => {};
