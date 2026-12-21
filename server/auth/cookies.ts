import type { Context } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import type { AuthConfig } from '../config.js';
import {
  OAUTH_TRANSACTION_TTL_SECONDS,
  type AuthService,
  type TransactionCookieAttributes,
} from './service.js';

export function setSessionCookie(
  c: Context,
  config: AuthConfig,
  rawToken: string
): void {
  setCookie(c, config.sessionCookieName, rawToken, {
    httpOnly: true,
    sameSite: config.cookieSameSite,
    secure: config.cookieSecure,
    path: '/',
    maxAge: config.sessionTtlSeconds,
  });
}

export function clearSessionCookie(c: Context, config: AuthConfig): void {
  deleteCookie(c, config.sessionCookieName, {
    path: '/',
    httpOnly: true,
    sameSite: config.cookieSameSite,
    secure: config.cookieSecure,
  });
}

export function setTransactionCookie(
  c: Context,
  authService: AuthService,
  value: string,
  attributes: TransactionCookieAttributes
): void {
  setCookie(c, authService.transactionCookieName, value, {
    httpOnly: true,
    sameSite: attributes.sameSite,
    secure: attributes.secure,
    path: '/api/auth/callback',
    maxAge: OAUTH_TRANSACTION_TTL_SECONDS,
  });
}

export function clearTransactionCookie(
  c: Context,
  authService: AuthService,
  attributes: TransactionCookieAttributes
): void {
  deleteCookie(c, authService.transactionCookieName, {
    path: '/api/auth/callback',
    httpOnly: true,
    sameSite: attributes.sameSite,
    secure: attributes.secure,
  });
}
