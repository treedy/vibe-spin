import React from 'react';
import { Cloud, HardDrive, Shield, X } from 'lucide-react';
import { Modal } from './Modal';

interface PrivacyModalProps {
  isOpen: boolean;
  onClose: () => void;
  triggerRef?: React.RefObject<HTMLElement | null>;
}

const PRIVACY_MODAL_BODY = (
  <div className="privacy-modal-content privacy-policy-body">
    <p className="privacy-policy-lead">
      VibeSpin works locally in your browser by default with no account
      required. Signing in is optional and is only used to sync your spin
      history across devices.
    </p>

    <div className="privacy-mode-list">
      <section
        className="privacy-mode-card privacy-mode-card--local"
        aria-labelledby="privacy-mode-local-title"
      >
        <div className="privacy-mode-header">
          <div className="privacy-mode-heading">
            <HardDrive
              size={15}
              className="privacy-mode-icon privacy-mode-icon--local"
              aria-hidden="true"
            />
            <h3 id="privacy-mode-local-title" className="privacy-mode-title">
              Local-only mode
            </h3>
          </div>
          <span className="privacy-mode-pill privacy-mode-pill--local">
            Default <span aria-hidden="true">·</span> Signed out
          </span>
        </div>
        <ul className="privacy-mode-points">
          <li>
            <strong>Browser storage only:</strong> wheel state, custom palettes,
            settings, and spin history remain in your browser&apos;s{' '}
            <code>localStorage</code>.
          </li>
          <li>
            <strong>No server transmission or cookies:</strong> none of your
            wheel data or spin history is sent off your device (only lightweight
            sign-in status checks run), and no session cookies are set.
          </li>
        </ul>
      </section>

      <section
        className="privacy-mode-card privacy-mode-card--synced"
        aria-labelledby="privacy-mode-synced-title"
      >
        <div className="privacy-mode-header">
          <div className="privacy-mode-heading">
            <Cloud
              size={15}
              className="privacy-mode-icon privacy-mode-icon--synced"
              aria-hidden="true"
            />
            <h3 id="privacy-mode-synced-title" className="privacy-mode-title">
              Signed-in mode
            </h3>
          </div>
          <span className="privacy-mode-pill privacy-mode-pill--synced">
            Optional <span aria-hidden="true">·</span> Sync
          </span>
        </div>
        <ul className="privacy-mode-points">
          <li>
            <strong>OAuth/OIDC sign-in providers:</strong> authenticate
            optionally with Google, GitHub, Apple, or Meta (when enabled on this
            server). We store your provider identifier and basic profile info
            returned by the provider (display name, email address, and avatar
            URL if provided).
          </li>
          <li>
            <strong>Essential session cookies:</strong> uses an{' '}
            <code>HttpOnly</code> session cookie (plus a short-lived sign-in
            cookie during authentication) strictly to keep you signed in for up
            to 30 days by default, and clears it when you sign out.
          </li>
          <li>
            <strong>Server-side spin history:</strong> spin history entries
            (wheel name, winning label, color, and timestamp) are stored on the
            self-hosted PostgreSQL backend for cross-device sync and can be
            deleted individually or cleared anytime. Any existing local spin
            history on the browser is automatically uploaded to your account
            when you sign in.
          </li>
          <li>
            <strong>Local cache &amp; device storage:</strong> wheel
            configurations, custom palettes, and settings stay in your
            browser&apos;s <code>localStorage</code>. Synced spin history is
            also cached locally with an offline sync queue; signing out clears
            the local history cache (any unsynced offline changes remain queued
            until synced).
          </li>
        </ul>
      </section>
    </div>

    <div className="privacy-policy-footer">
      <p>
        <strong>Tracking &amp; third-party resources:</strong> no advertising,
        analytics, or tracking cookies. Web fonts are loaded from Google Fonts.
      </p>
      <p>
        <strong>Contact &amp; account deletion:</strong> to ask a question or
        request account deletion,{' '}
        <a
          href="https://github.com/treedy/vibe-spin/issues"
          target="_blank"
          rel="noopener noreferrer"
        >
          open an issue on GitHub
        </a>
        .
      </p>
    </div>
  </div>
);

export function PrivacyModal({
  isOpen,
  onClose,
  triggerRef,
}: PrivacyModalProps) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="Privacy policy"
      {...(triggerRef ? { triggerRef } : {})}
    >
      <div className="privacy-modal-header">
        <div className="privacy-modal-heading">
          <span className="privacy-modal-badge" aria-hidden="true">
            <Shield size={15} />
          </span>
          <h2 className="privacy-modal-title">Privacy</h2>
        </div>
        <button
          type="button"
          className="templates-close-btn"
          onClick={onClose}
          aria-label="Close privacy policy"
        >
          <X size={18} />
        </button>
      </div>
      {PRIVACY_MODAL_BODY}
      <div className="privacy-modal-actions">
        <button type="button" className="header-btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
