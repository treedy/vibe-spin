import React, { lazy, Suspense, useCallback, useRef, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { getUserDisplayLabel } from '../types/auth';
import { AuthAvatar } from './AuthAvatar';

const SignInModal = lazy(() =>
  import('./SignInModal').then((module) => ({
    default: module.SignInModal,
  }))
);

const AccountMenu = lazy(() =>
  import('./AccountMenu').then((module) => ({
    default: module.AccountMenu,
  }))
);

export function AuthControl() {
  const {
    status,
    user,
    providers,
    authError,
    isLoggingOut,
    logoutError,
    refresh,
    logout,
    clearAuthError,
    clearLogoutError,
    getLoginUrl,
  } = useAuth();

  const [signInOpen, setSignInOpen] = useState(false);
  const [hasOpenedSignIn, setHasOpenedSignIn] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [hasOpenedAccountMenu, setHasOpenedAccountMenu] = useState(false);
  const avatarButtonRef = useRef<HTMLButtonElement>(null);
  const accountMenuOpenRef = useRef(accountMenuOpen);
  accountMenuOpenRef.current = accountMenuOpen;

  const isAuthenticated = status === 'authenticated' && user !== null;
  const isOpen = isAuthenticated ? accountMenuOpen : signInOpen;
  const displayLabel = user ? getUserDisplayLabel(user) : null;

  const closeAccountMenu = useCallback(
    (restoreFocus = false) => {
      setAccountMenuOpen(false);
      clearLogoutError();
      if (restoreFocus) {
        avatarButtonRef.current?.focus();
      }
    },
    [clearLogoutError]
  );

  const closeSignInModal = useCallback(() => {
    setSignInOpen(false);
  }, []);

  const handleAvatarClick = useCallback(() => {
    if (isAuthenticated) {
      setSignInOpen(false);
      setHasOpenedAccountMenu(true);
      clearLogoutError();
      setAccountMenuOpen((prev) => !prev);
    } else {
      setAccountMenuOpen(false);
      setHasOpenedSignIn(true);
      setSignInOpen(true);
    }
  }, [isAuthenticated, clearLogoutError]);

  const handleSignOut = useCallback(async () => {
    const ok = await logout();
    if (ok) {
      const wasOpen = accountMenuOpenRef.current;
      setAccountMenuOpen(false);
      if (wasOpen) {
        avatarButtonRef.current?.focus();
      }
    }
  }, [logout]);

  const handleRetry = useCallback(() => {
    void refresh();
  }, [refresh]);

  const avatarAriaLabel = isAuthenticated
    ? `Account menu for ${displayLabel}`
    : 'Sign in';

  const avatarClassName = [
    'avatar-btn',
    isAuthenticated ? 'avatar-btn--authenticated' : '',
    status === 'loading' ? 'avatar-btn--loading' : '',
    isOpen ? 'avatar-btn--open' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <div className="auth-control">
        <button
          ref={avatarButtonRef}
          type="button"
          className={avatarClassName}
          onClick={handleAvatarClick}
          aria-label={avatarAriaLabel}
          aria-expanded={isOpen}
          aria-haspopup="dialog"
          {...(isAuthenticated && accountMenuOpen
            ? { 'aria-controls': 'account-menu' }
            : {})}
          title={isAuthenticated ? (displayLabel ?? 'Account') : 'Sign in'}
        >
          <AuthAvatar user={isAuthenticated ? user : null} size="sm" />
          {isAuthenticated ? (
            <span className="avatar-status-dot" aria-hidden="true" />
          ) : null}
        </button>

        {isAuthenticated && hasOpenedAccountMenu ? (
          <Suspense fallback={null}>
            <AccountMenu
              isOpen={accountMenuOpen}
              user={user}
              triggerRef={avatarButtonRef}
              isLoggingOut={isLoggingOut}
              logoutError={logoutError}
              onClose={closeAccountMenu}
              onSignOut={handleSignOut}
            />
          </Suspense>
        ) : null}
      </div>

      {hasOpenedSignIn ? (
        <Suspense fallback={null}>
          <SignInModal
            isOpen={!isAuthenticated && signInOpen}
            onClose={closeSignInModal}
            triggerRef={avatarButtonRef}
            status={status}
            providers={providers}
            authError={authError}
            onClearAuthError={clearAuthError}
            onRetry={handleRetry}
            getLoginUrl={getLoginUrl}
          />
        </Suspense>
      ) : null}

      {authError && !signInOpen ? (
        <div className="toast toast--error" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{authError}</span>
          <button
            type="button"
            className="toast-dismiss-btn"
            onClick={clearAuthError}
            aria-label="Dismiss sign-in error"
          >
            <X size={14} />
          </button>
        </div>
      ) : logoutError && !accountMenuOpen ? (
        <div className="toast toast--error" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{logoutError}</span>
          <button
            type="button"
            className="toast-dismiss-btn"
            onClick={clearLogoutError}
            aria-label="Dismiss sign-out error"
          >
            <X size={14} />
          </button>
        </div>
      ) : null}
    </>
  );
}
