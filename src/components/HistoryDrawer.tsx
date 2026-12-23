import React from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import {
  X,
  Trash2,
  Clock,
  Cloud,
  CloudOff,
  RefreshCw,
  HardDrive,
  AlertCircle,
} from 'lucide-react';
import type { HistorySyncStatus, SpinEntry } from '../hooks/useSpinHistory';
import { formatRelativeTime, formatAbsoluteTime } from '../utils/timeFormat';

export interface HistoryDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  history: SpinEntry[];
  onClearHistory: () => void;
  onDeleteEntry?: ((id: string) => void) | undefined;
  syncStatus?: HistorySyncStatus | undefined;
  isInitialSync?: boolean | undefined;
  pendingCount?: number | undefined;
  onRetrySync?: (() => void) | undefined;
}

const listVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.04 },
  },
};

const itemVariants = {
  hidden: { opacity: 0, x: 20 },
  visible: {
    opacity: 1,
    x: 0,
    transition: { type: 'spring' as const, stiffness: 300, damping: 24 },
  },
  exit: {
    opacity: 0,
    x: 16,
    transition: { duration: 0.16 },
  },
};

function getSyncBadgeLabel(
  syncStatus: HistorySyncStatus,
  pendingCount: number
): string {
  const pendingSuffix = pendingCount > 0 ? ` · ${pendingCount} pending` : '';
  switch (syncStatus) {
    case 'synced':
      return 'Synced';
    case 'syncing':
      return 'Syncing…';
    case 'offline':
      return `Offline${pendingSuffix}`;
    case 'error':
      return `Sync paused${pendingSuffix}`;
    case 'local':
    default:
      return 'Local only';
  }
}

export function HistoryDrawer({
  isOpen,
  onClose,
  history,
  onClearHistory,
  onDeleteEntry,
  syncStatus,
  isInitialSync = false,
  pendingCount = 0,
  onRetrySync,
}: HistoryDrawerProps) {
  const shouldReduceMotion = useReducedMotion();

  const handleClear = () => {
    if (window.confirm('Clear all spin history? This cannot be undone.')) {
      onClearHistory();
    }
  };

  const showRetryButton =
    Boolean(onRetrySync) &&
    (syncStatus === 'offline' || syncStatus === 'error');

  const renderSyncIcon = (status: HistorySyncStatus) => {
    switch (status) {
      case 'synced':
        return (
          <>
            <span className="history-sync-dot" aria-hidden="true" />
            <Cloud size={12} aria-hidden="true" />
          </>
        );
      case 'syncing':
        return (
          <motion.span
            className="history-sync-spinner"
            animate={shouldReduceMotion ? { rotate: 0 } : { rotate: 360 }}
            transition={
              shouldReduceMotion
                ? { duration: 0 }
                : { duration: 1, repeat: Infinity, ease: 'linear' }
            }
            aria-hidden="true"
          >
            <RefreshCw size={12} />
          </motion.span>
        );
      case 'offline':
        return <CloudOff size={12} aria-hidden="true" />;
      case 'error':
        return <AlertCircle size={12} aria-hidden="true" />;
      case 'local':
      default:
        return <HardDrive size={12} aria-hidden="true" />;
    }
  };

  return (
    <AnimatePresence>
      {isOpen ? (
        <>
          <motion.div
            className="history-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: shouldReduceMotion ? 0 : 0.2 }}
            onClick={onClose}
          />

          <motion.div
            className="history-drawer"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={
              shouldReduceMotion
                ? { duration: 0 }
                : { type: 'spring', damping: 30, stiffness: 300 }
            }
          >
            <div className="history-drawer-header">
              <div className="history-drawer-title-group">
                <Clock size={15} />
                <h2 className="history-drawer-title">Spin History</h2>
              </div>
              <div className="history-drawer-actions">
                {history.length > 0 ? (
                  <button className="history-clear-btn" onClick={handleClear}>
                    <Trash2 size={13} />
                    Clear
                  </button>
                ) : null}
                <button
                  className="history-close-btn"
                  onClick={onClose}
                  aria-label="Close history"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className="history-meta-bar">
              <p className="history-count">
                {history.length} {history.length === 1 ? 'spin' : 'spins'}{' '}
                recorded
              </p>

              {syncStatus ? (
                <div className="history-sync-controls">
                  <motion.span
                    className={`history-sync-badge history-sync-badge--${syncStatus}`}
                    role="status"
                    aria-live="polite"
                    initial={shouldReduceMotion ? false : { opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: shouldReduceMotion ? 0 : 0.16 }}
                  >
                    {renderSyncIcon(syncStatus)}
                    <span>{getSyncBadgeLabel(syncStatus, pendingCount)}</span>
                  </motion.span>

                  {showRetryButton ? (
                    <button
                      type="button"
                      className="history-sync-retry-btn"
                      onClick={onRetrySync}
                      aria-label="Retry syncing spin history"
                    >
                      Retry
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            {history.length === 0 ? (
              <div className="history-empty">
                {isInitialSync && syncStatus === 'syncing' ? (
                  <>
                    <motion.span
                      className="history-empty-sync-icon"
                      animate={
                        shouldReduceMotion ? { rotate: 0 } : { rotate: 360 }
                      }
                      transition={
                        shouldReduceMotion
                          ? { duration: 0 }
                          : { duration: 1.4, repeat: Infinity, ease: 'linear' }
                      }
                      aria-hidden="true"
                    >
                      <RefreshCw size={24} />
                    </motion.span>
                    <p>Syncing your spin history…</p>
                  </>
                ) : (
                  <>
                    <span className="history-empty-icon">🎡</span>
                    <p>No spins yet. Give the wheel a spin!</p>
                  </>
                )}
              </div>
            ) : (
              <motion.div
                className="history-list"
                variants={listVariants}
                initial={shouldReduceMotion ? false : 'hidden'}
                animate="visible"
              >
                <AnimatePresence>
                  {history.map((entry) => (
                    <motion.div
                      key={entry.id}
                      className="history-entry"
                      variants={itemVariants}
                      exit={
                        shouldReduceMotion
                          ? { opacity: 0, transition: { duration: 0 } }
                          : 'exit'
                      }
                    >
                      <div
                        className="history-swatch"
                        style={{ background: entry.color }}
                      />
                      <div className="history-entry-info">
                        <span className="history-entry-label">
                          {entry.label}
                        </span>
                        <span className="history-entry-wheel">
                          {entry.wheelName}
                        </span>
                      </div>
                      <div className="history-entry-time">
                        <span className="history-entry-relative">
                          {formatRelativeTime(entry.ts)}
                        </span>
                        <span className="history-entry-absolute">
                          {formatAbsoluteTime(entry.ts)}
                        </span>
                      </div>
                      {onDeleteEntry ? (
                        <button
                          type="button"
                          className="history-entry-delete"
                          onClick={() => onDeleteEntry(entry.id)}
                          aria-label={`Delete ${entry.label} spin`}
                          title="Delete entry"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      ) : null}
                    </motion.div>
                  ))}
                </AnimatePresence>
              </motion.div>
            )}
          </motion.div>
        </>
      ) : null}
    </AnimatePresence>
  );
}
