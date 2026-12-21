import React, { useEffect, useRef } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { AlertCircle, Loader2, LogOut } from 'lucide-react';
import {
  getUserDisplayLabel,
  OIDC_PROVIDER_META,
  type AuthenticatedUser,
  type OidcProviderId,
} from '../types/auth';
import { AuthAvatar } from './AuthAvatar';
import { ProviderIcon } from './ProviderIcons';

const popoverVariants = {
  hidden: { opacity: 0, y: -8, scale: 0.96 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { type: 'spring' as const, stiffness: 420, damping: 30 },
  },
  exit: {
    opacity: 0,
    y: -4,
    scale: 0.98,
    transition: { duration: 0.12 },
  },
};

const reducedPopoverVariants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0.01 } },
  exit: { opacity: 0, transition: { duration: 0.01 } },
};

interface AccountMenuProps {
  isOpen: boolean;
  user: AuthenticatedUser;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  isLoggingOut: boolean;
  logoutError: string | null;
  onClose: (restoreFocus?: boolean) => void;
  onSignOut: () => void;
}

export function AccountMenu({
  isOpen,
  user,
  triggerRef,
  isLoggingOut,
  logoutError,
  onClose,
  onSignOut,
}: AccountMenuProps) {
  const shouldReduceMotion = useReducedMotion();
  const menuRef = useRef<HTMLDivElement>(null);

  const displayLabel = getUserDisplayLabel(user);
  const showSecondaryEmail = Boolean(
    user.email && user.displayName && user.email !== user.displayName
  );

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const menuEl = menuRef.current;
    const firstAction = menuEl?.querySelector<HTMLElement>(
      'button:not([disabled]), [href]'
    );
    firstAction?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose(true);
      }
    };

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuEl?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      onClose(false);
    };

    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuEl?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      onClose(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('focusin', handleFocusIn);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('focusin', handleFocusIn);
    };
  }, [isOpen, onClose, triggerRef]);

  const handleSignOutClick = () => {
    if (isLoggingOut) {
      return;
    }
    onSignOut();
  };

  return (
    <AnimatePresence>
      {isOpen ? (
        <motion.div
          ref={menuRef}
          id="account-menu"
          className="account-menu"
          role="dialog"
          aria-label="Account"
          variants={
            shouldReduceMotion ? reducedPopoverVariants : popoverVariants
          }
          initial="hidden"
          animate="visible"
          exit="exit"
        >
          <div className="account-menu-header">
            <div className="account-menu-avatar">
              <AuthAvatar user={user} size="md" />
            </div>
            <div className="account-menu-identity">
              <span className="account-menu-name">{displayLabel}</span>
              {showSecondaryEmail ? (
                <span className="account-menu-email">{user.email}</span>
              ) : null}
              <span className="account-menu-status">
                <span className="account-menu-status-dot" aria-hidden="true" />
                Signed in
              </span>
            </div>
          </div>

          {user.providers.length > 0 ? (
            <div className="account-menu-providers">
              <span className="account-menu-section-label">Connected</span>
              <div className="account-provider-chips">
                {user.providers.map((providerId: OidcProviderId) => {
                  const meta = OIDC_PROVIDER_META[providerId];
                  return (
                    <span key={providerId} className="account-provider-chip">
                      <ProviderIcon provider={providerId} size={13} />
                      <span>{meta.name}</span>
                    </span>
                  );
                })}
              </div>
            </div>
          ) : null}

          {logoutError ? (
            <div className="auth-inline-error" role="alert">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{logoutError}</span>
            </div>
          ) : null}

          <div className="account-menu-divider" />

          <div className="account-menu-actions">
            <button
              type="button"
              className="account-signout-btn"
              onClick={handleSignOutClick}
              {...(isLoggingOut ? { 'aria-disabled': true } : {})}
            >
              {isLoggingOut ? (
                <Loader2
                  size={16}
                  className="auth-spinner"
                  aria-hidden="true"
                />
              ) : (
                <LogOut size={16} aria-hidden="true" />
              )}
              <span>{isLoggingOut ? 'Signing out…' : 'Sign out'}</span>
            </button>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
