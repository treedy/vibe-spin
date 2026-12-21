import React from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  AlertCircle,
  ArrowUpRight,
  CloudOff,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  OIDC_PROVIDER_META,
  type AuthStatus,
  type OidcProviderId,
} from '../types/auth';
import { Modal } from './Modal';
import { ProviderIcon } from './ProviderIcons';

const providerItemVariants = {
  hidden: { opacity: 0, y: 6 },
  visible: (index: number) => ({
    opacity: 1,
    y: 0,
    transition: {
      delay: index * 0.04,
      type: 'spring' as const,
      stiffness: 380,
      damping: 26,
    },
  }),
};

const reducedProviderItemVariants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0.01 } },
};

interface SignInModalProps {
  isOpen: boolean;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLElement | null>;
  status: AuthStatus;
  providers: OidcProviderId[];
  authError: string | null;
  onClearAuthError: () => void;
  onRetry: () => void;
  getLoginUrl: (provider: OidcProviderId) => string;
}

export function SignInModal({
  isOpen,
  onClose,
  triggerRef,
  status,
  providers,
  authError,
  onClearAuthError,
  onRetry,
  getLoginUrl,
}: SignInModalProps) {
  const shouldReduceMotion = useReducedMotion();

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      triggerRef={triggerRef}
      ariaLabel="Sign in"
    >
      <div className="privacy-modal-header">
        <div className="auth-modal-heading">
          <span className="auth-modal-badge" aria-hidden="true">
            <ShieldCheck size={15} />
          </span>
          <h2 className="privacy-modal-title">Sign in</h2>
        </div>
        <button
          type="button"
          className="templates-close-btn"
          onClick={onClose}
          aria-label="Close sign in"
        >
          <X size={18} />
        </button>
      </div>

      <div className="privacy-modal-content auth-modal-body">
        <p className="auth-modal-subtitle">
          Sign in with a provider below to connect your account. Signing in is
          completely optional — VibeSpin works fully locally without an account.
        </p>

        {authError ? (
          <div className="auth-inline-error" role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            <span className="auth-inline-error-text">{authError}</span>
            <button
              type="button"
              className="auth-inline-error-dismiss"
              onClick={onClearAuthError}
              aria-label="Dismiss sign-in error"
            >
              <X size={14} />
            </button>
          </div>
        ) : null}

        {status === 'loading' ? (
          <div className="auth-status-card" role="status">
            <Loader2 size={20} className="auth-spinner" aria-hidden="true" />
            <div className="auth-status-card-copy">
              <strong>Checking sign-in availability…</strong>
              <span>You can close this dialog and spin anytime.</span>
            </div>
          </div>
        ) : providers.length > 0 ? (
          <div className="auth-provider-list">
            {providers.map((providerId, index) => {
              const meta = OIDC_PROVIDER_META[providerId];
              return (
                <motion.a
                  key={providerId}
                  href={getLoginUrl(providerId)}
                  className={`auth-provider-btn auth-provider-btn--${providerId}`}
                  custom={index}
                  variants={
                    shouldReduceMotion
                      ? reducedProviderItemVariants
                      : providerItemVariants
                  }
                  initial="hidden"
                  animate="visible"
                  {...(shouldReduceMotion
                    ? {}
                    : {
                        whileHover: { x: 2, scale: 1.005 },
                        whileTap: { scale: 0.99 },
                      })}
                >
                  <span className="auth-provider-btn-left">
                    <span className="auth-provider-icon-wrap">
                      <ProviderIcon provider={providerId} size={18} />
                    </span>
                    <span>{meta.actionLabel}</span>
                  </span>
                  <ArrowUpRight
                    size={15}
                    className="auth-provider-arrow"
                    aria-hidden="true"
                  />
                </motion.a>
              );
            })}
          </div>
        ) : (
          <div className="auth-status-card auth-status-card--unavailable">
            <CloudOff
              size={20}
              className="auth-status-card-icon"
              aria-hidden="true"
            />
            <div className="auth-status-card-copy">
              <strong>
                {status === 'unavailable'
                  ? 'Sign-in is currently unavailable'
                  : 'No sign-in providers are configured'}
              </strong>
              <span>
                {status === 'unavailable'
                  ? 'The authentication service could not be reached. All local wheels, palettes, and spin history continue working normally.'
                  : 'Account sign-in is not enabled on this server yet. All local VibeSpin features remain available.'}
              </span>
              {status === 'unavailable' ? (
                <button
                  type="button"
                  className="header-btn auth-retry-btn"
                  onClick={onRetry}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  Retry
                </button>
              ) : null}
            </div>
          </div>
        )}
      </div>

      <div className="privacy-modal-actions auth-modal-footer">
        <button type="button" className="header-btn" onClick={onClose}>
          Continue without signing in
        </button>
      </div>
    </Modal>
  );
}
