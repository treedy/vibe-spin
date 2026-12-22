import {
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react';
import { useOptionalAuthContext } from '../context/AuthContext';
import { generateId } from '../utils/id';
import {
  HISTORY_SYNC_BATCH_SIZE,
  HistoryApiError,
  LOCAL_HISTORY_STORAGE_KEY,
  MAX_HISTORY_ENTRIES,
  MAX_SYNC_BATCH_BYTES,
  chunkEntriesForBatchSync,
  clearLocalHistoryStorage,
  clearServerHistory,
  clearUserCachedHistory,
  createClearOperation,
  createDeleteOperation,
  createUpsertOperation,
  deleteServerHistoryEntry,
  enqueueHistoryOperation,
  fetchServerHistory,
  getUserHistoryCacheKey,
  getUserHistoryQueueKey,
  isAbortError,
  isBrowserOffline,
  loadAllLocalHistoryForMigration,
  loadLocalHistory,
  loadUserCachedHistory,
  loadUserPendingQueue,
  mutateUserPendingQueue,
  postSingleHistoryEntry,
  reconcileHistoryEntries,
  removeCompletedOperations,
  removeLocalHistoryEntriesByIds,
  sanitizeNewSpinEntryInput,
  saveLocalHistory,
  saveUserCachedHistory,
  syncHistoryBatch,
  type LocalMigrationItem,
  type PendingHistoryOperation,
  type SpinEntry,
} from '../utils/historySync';

export type { SpinEntry };

export type HistorySyncStatus =
  | 'local'
  | 'syncing'
  | 'synced'
  | 'offline'
  | 'error';

export interface UseSpinHistoryResult {
  history: SpinEntry[];
  addEntry: (entry: Omit<SpinEntry, 'id' | 'ts'>) => void;
  deleteEntry: (id: string) => void;
  clearHistory: () => void;
  syncStatus: HistorySyncStatus;
  pendingCount: number;
  isSyncing: boolean;
  isInitialSync: boolean;
  syncNow: () => Promise<void>;
}

const UNAVAILABLE_REFRESH_COOLDOWN_MS = 10_000;

function isNonRetryableClientError(err: unknown): err is HistoryApiError {
  return err instanceof HistoryApiError && !err.isRetryable && !err.isAuthError;
}

function isBisectableBatchError(err: unknown): err is HistoryApiError {
  return (
    err instanceof HistoryApiError && (err.status === 400 || err.status === 413)
  );
}

async function withCrossTabSyncLock<T>(
  userId: string,
  fn: () => Promise<T>
): Promise<T> {
  const locks =
    typeof navigator !== 'undefined'
      ? (
          navigator as Navigator & {
            locks?: {
              request?: <R>(
                name: string,
                callback: () => Promise<R> | R
              ) => Promise<R>;
            };
          }
        ).locks
      : undefined;

  if (typeof locks?.request === 'function') {
    return locks.request(`vibe-spin:history:sync:${userId}`, () => fn());
  }
  return fn();
}

interface BisectResult<T> {
  syncedCount: number;
  failedLeaves: Array<{ item: T; status: number | null }>;
  halted: boolean;
}

async function bisectBatchRecursive<T extends { entry: SpinEntry }>(
  items: readonly T[],
  signal: AbortSignal,
  isStale: () => boolean,
  onBatchSynced: (syncedItems: readonly T[]) => boolean
): Promise<BisectResult<T>> {
  if (items.length === 0 || isStale()) {
    return { syncedCount: 0, failedLeaves: [], halted: isStale() };
  }

  try {
    await syncHistoryBatch(
      items.map((item) => item.entry),
      signal
    );
    if (isStale()) {
      return { syncedCount: 0, failedLeaves: [], halted: true };
    }
    const persisted = onBatchSynced(items);
    return {
      syncedCount: items.length,
      failedLeaves: [],
      halted: !persisted,
    };
  } catch (err) {
    if (!isBisectableBatchError(err)) {
      throw err;
    }
    if (isStale()) {
      return { syncedCount: 0, failedLeaves: [], halted: true };
    }

    if (items.length === 1) {
      return {
        syncedCount: 0,
        failedLeaves: [{ item: items[0]!, status: err.status }],
        halted: false,
      };
    }

    const mid = Math.floor(items.length / 2);
    const left = await bisectBatchRecursive(
      items.slice(0, mid),
      signal,
      isStale,
      onBatchSynced
    );
    if (left.halted || isStale()) {
      return { ...left, halted: true };
    }
    const right = await bisectBatchRecursive(
      items.slice(mid),
      signal,
      isStale,
      onBatchSynced
    );
    return {
      syncedCount: left.syncedCount + right.syncedCount,
      failedLeaves: [...left.failedLeaves, ...right.failedLeaves],
      halted: right.halted,
    };
  }
}

/**
 * Uploads a batch via POST /api/history/sync. Only bisects on 400 or 413 so
 * valid entries upload while individual bad entries are dropped. If a
 * multi-entry batch fails on EVERY leaf with the exact same status (systemic
 * error), throws instead of dropping all user data. Non-bisectable errors
 * (including 415, 404, 200 text/html, 401, 5xx, network errors) always throw
 * without dropping entries.
 */
async function syncBatchWithBisect<T extends { entry: SpinEntry }>(
  items: readonly T[],
  signal: AbortSignal,
  isStale: () => boolean,
  onBatchResolved: (resolvedItems: readonly T[]) => boolean
): Promise<boolean> {
  if (items.length === 0 || isStale()) {
    return true;
  }

  const result = await bisectBatchRecursive(
    items,
    signal,
    isStale,
    onBatchResolved
  );

  if (result.halted || isStale()) {
    return false;
  }

  if (result.failedLeaves.length === 0) {
    return true;
  }

  // Systemic error guard: if a multi-entry batch synced zero items and every
  // leaf failed with the exact same status, abort instead of dropping all data.
  if (items.length > 1 && result.syncedCount === 0) {
    const firstStatus = result.failedLeaves[0]?.status ?? null;
    const allSameStatus = result.failedLeaves.every(
      (leaf) => leaf.status === firstStatus
    );
    if (allSameStatus) {
      throw new HistoryApiError(
        `Batch sync failed for all entries (${String(firstStatus)})`,
        { status: firstStatus }
      );
    }
  }

  return onBatchResolved(result.failedLeaves.map((leaf) => leaf.item));
}

export function useSpinHistory(): UseSpinHistoryResult {
  const auth = useOptionalAuthContext();
  const authStatus = auth?.status ?? 'unauthenticated';
  const refreshAuth = auth?.refresh;
  const authenticatedUserId =
    authStatus === 'authenticated' && auth?.user ? auth.user.id : null;

  const [history, setHistory] = useState<SpinEntry[]>(loadLocalHistory);
  const [syncStatus, setSyncStatus] = useState<HistorySyncStatus>('local');
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [isInitialSync, setIsInitialSync] = useState<boolean>(false);

  const isMountedRef = useRef(true);
  const historyRef = useRef<SpinEntry[]>(history);
  const authStatusRef = useRef(authStatus);
  const refreshAuthRef = useRef(refreshAuth);

  useLayoutEffect(() => {
    historyRef.current = history;
    authStatusRef.current = authStatus;
    refreshAuthRef.current = refreshAuth;
  }, [history, authStatus, refreshAuth]);

  const activeUserIdRef = useRef<string | null>(null);
  const prevAuthenticatedUserIdRef = useRef<string | null>(null);
  const sessionGenerationRef = useRef(0);
  const activeAbortControllerRef = useRef<AbortController | null>(null);
  const activeFlushPromiseRef = useRef<Promise<void> | null>(null);
  const isFlushingRef = useRef(false);
  const rerunRequestedRef = useRef(false);
  const needsReconcileRef = useRef(false);
  const hasHydratedUserRef = useRef(false);
  const hasRefreshedOn401Ref = useRef(false);
  const lastUnavailableRefreshAtRef = useRef(0);
  const pendingQueueRef = useRef<PendingHistoryOperation[]>([]);
  const isQueueStorageSyncedRef = useRef<boolean>(true);
  const unmigratedLocalCountRef = useRef<number>(0);

  const updateHistoryState = useCallback((next: SpinEntry[]) => {
    historyRef.current = next;
    setHistory(next);
  }, []);

  const applyQueueMutation = useCallback(
    (
      userId: string,
      mutator: (current: PendingHistoryOperation[]) => PendingHistoryOperation[]
    ): PendingHistoryOperation[] => {
      const result = mutateUserPendingQueue(userId, mutator, {
        useInMemoryFallback: !isQueueStorageSyncedRef.current,
        fallbackQueue: pendingQueueRef.current,
      });
      pendingQueueRef.current = result.queue;
      isQueueStorageSyncedRef.current = result.persisted;
      return result.queue;
    },
    []
  );

  const refreshPendingQueueFromStorage = useCallback((userId: string) => {
    if (isQueueStorageSyncedRef.current) {
      pendingQueueRef.current = loadUserPendingQueue(userId);
    }
  }, []);

  const computePendingCount = useCallback((): number => {
    return pendingQueueRef.current.length + unmigratedLocalCountRef.current;
  }, []);

  const runSync = useCallback(
    async (
      userId: string,
      generation: number,
      options: { forceReconcile?: boolean } = {}
    ): Promise<void> => {
      const isStale = () =>
        !isMountedRef.current ||
        generation !== sessionGenerationRef.current ||
        activeUserIdRef.current !== userId;

      if (isStale()) {
        return;
      }

      if (options.forceReconcile) {
        needsReconcileRef.current = true;
      }

      if (isFlushingRef.current) {
        rerunRequestedRef.current = true;
        await (activeFlushPromiseRef.current ?? Promise.resolve());
        return;
      }

      if (isBrowserOffline()) {
        setPendingCount(computePendingCount());
        setSyncStatus('offline');
        setIsInitialSync(false);
        return;
      }

      isFlushingRef.current = true;
      const controller = new AbortController();
      activeAbortControllerRef.current = controller;
      setSyncStatus('syncing');
      if (!hasHydratedUserRef.current) {
        setIsInitialSync(true);
      }

      let resolveFlushDone!: () => void;
      const flushPromise = new Promise<void>((resolve) => {
        resolveFlushDone = resolve;
      });
      activeFlushPromiseRef.current = flushPromise;

      let migrationStorageFailed = false;
      let shouldScheduleRerun = false;

      try {
        await withCrossTabSyncLock(userId, async () => {
          do {
            rerunRequestedRef.current = false;

            // 1. Drain ordered pending user queue FIRST so an older queued
            //    `clear` executes before migrating newer anonymous spins.
            //    Re-read persisted queue before each op (when storage is synced)
            //    to avoid replaying ops already flushed by another tab.
            refreshPendingQueueFromStorage(userId);
            while (pendingQueueRef.current.length > 0) {
              if (isStale()) {
                return;
              }

              const head = pendingQueueRef.current[0]!;
              if (head.type === 'clear') {
                try {
                  await clearServerHistory(controller.signal);
                } catch (err) {
                  if (!isNonRetryableClientError(err)) {
                    throw err;
                  }
                }
                if (isStale()) {
                  return;
                }
                applyQueueMutation(userId, (q) =>
                  removeCompletedOperations(q, new Set([head.opId]))
                );
              } else if (head.type === 'delete') {
                try {
                  await deleteServerHistoryEntry(head.id, controller.signal);
                } catch (err) {
                  if (!isNonRetryableClientError(err)) {
                    throw err;
                  }
                }
                if (isStale()) {
                  return;
                }
                applyQueueMutation(userId, (q) =>
                  removeCompletedOperations(q, new Set([head.opId]))
                );
              } else {
                // Collect consecutive upsert operations and pack into count + byte bounded chunks
                const consecutiveUpserts: Array<
                  Extract<PendingHistoryOperation, { type: 'upsert' }>
                > = [];
                for (const op of pendingQueueRef.current) {
                  if (op.type !== 'upsert') {
                    break;
                  }
                  consecutiveUpserts.push(op);
                }

                if (consecutiveUpserts.length === 1) {
                  const singleOp = consecutiveUpserts[0]!;
                  try {
                    await postSingleHistoryEntry(
                      singleOp.entry,
                      controller.signal
                    );
                  } catch (err) {
                    if (!isNonRetryableClientError(err)) {
                      throw err;
                    }
                  }
                  if (isStale()) {
                    return;
                  }
                  applyQueueMutation(userId, (q) =>
                    removeCompletedOperations(q, new Set([singleOp.opId]))
                  );
                } else {
                  const opsByEntryId = new Map<
                    string,
                    Extract<PendingHistoryOperation, { type: 'upsert' }>
                  >();
                  for (const op of consecutiveUpserts) {
                    opsByEntryId.set(op.entry.id, op);
                  }

                  const entryChunks = chunkEntriesForBatchSync(
                    consecutiveUpserts.map((op) => op.entry),
                    HISTORY_SYNC_BATCH_SIZE,
                    MAX_SYNC_BATCH_BYTES
                  );
                  const firstChunk = entryChunks[0] ?? [];
                  const chunkOps = firstChunk
                    .map((entry) => opsByEntryId.get(entry.id))
                    .filter(
                      (
                        op
                      ): op is Extract<
                        PendingHistoryOperation,
                        { type: 'upsert' }
                      > => op !== undefined
                    );

                  await syncBatchWithBisect(
                    chunkOps,
                    controller.signal,
                    isStale,
                    (resolvedOps) => {
                      const completedIds = new Set(
                        resolvedOps.map((op) => op.opId)
                      );
                      applyQueueMutation(userId, (q) =>
                        removeCompletedOperations(q, completedIds)
                      );
                      setPendingCount(computePendingCount());
                      return true;
                    }
                  );

                  if (isStale()) {
                    return;
                  }
                }
              }

              setPendingCount(computePendingCount());
              refreshPendingQueueFromStorage(userId);
            }

            // 2. Migrate anonymous localStorage entries via batch-sync endpoint
            //    (chunked by count <= 500 AND byte size <= 750 KB, with bisect on 400/413).
            let unmigratedItems: LocalMigrationItem[] =
              loadAllLocalHistoryForMigration();
            unmigratedLocalCountRef.current = unmigratedItems.length;

            while (unmigratedItems.length > 0) {
              if (isStale()) {
                return;
              }

              const previousCount = unmigratedItems.length;
              const itemById = new Map<string, LocalMigrationItem>();
              for (const item of unmigratedItems) {
                itemById.set(item.entry.id, item);
              }

              const entryChunks = chunkEntriesForBatchSync(
                unmigratedItems.map((item) => item.entry),
                HISTORY_SYNC_BATCH_SIZE,
                MAX_SYNC_BATCH_BYTES
              );
              const firstChunkEntries = entryChunks[0] ?? [];
              const firstChunkItems = firstChunkEntries
                .map((entry) => itemById.get(entry.id))
                .filter(
                  (item): item is LocalMigrationItem => item !== undefined
                );

              let storageWriteFailed = false;
              await syncBatchWithBisect(
                firstChunkItems,
                controller.signal,
                isStale,
                (resolvedItems) => {
                  const idsToRemove = new Set<string>();
                  for (const item of resolvedItems) {
                    idsToRemove.add(item.entry.id);
                    for (const originalId of item.originalIds) {
                      idsToRemove.add(originalId);
                    }
                  }
                  const persisted = removeLocalHistoryEntriesByIds(idsToRemove);
                  needsReconcileRef.current = true;
                  const nextUnmigrated = loadAllLocalHistoryForMigration();
                  unmigratedLocalCountRef.current = nextUnmigrated.length;
                  setPendingCount(computePendingCount());
                  if (!persisted) {
                    storageWriteFailed = true;
                    return false;
                  }
                  return true;
                }
              );

              if (isStale()) {
                return;
              }

              const nextItems = loadAllLocalHistoryForMigration();
              unmigratedLocalCountRef.current = nextItems.length;
              setPendingCount(computePendingCount());

              // Guard against endless loops if localStorage writes fail or cannot shrink
              if (storageWriteFailed || nextItems.length >= previousCount) {
                migrationStorageFailed = true;
                break;
              }

              unmigratedItems = nextItems;

              // If new user mutations arrived mid-migration, loop back to drain them
              refreshPendingQueueFromStorage(userId);
              if (pendingQueueRef.current.length > 0) {
                rerunRequestedRef.current = true;
                break;
              }
            }

            // 3. Reconcile with server history when needed (initial sign-in,
            //    after migration, or after recovering from offline/error)
            if (needsReconcileRef.current && !rerunRequestedRef.current) {
              needsReconcileRef.current = false;
              const serverEntries = await fetchServerHistory({
                limit: MAX_HISTORY_ENTRIES,
                offset: 0,
                signal: controller.signal,
              });
              if (isStale()) {
                return;
              }

              refreshPendingQueueFromStorage(userId);
              const remainingLocal = loadAllLocalHistoryForMigration();
              unmigratedLocalCountRef.current = remainingLocal.length;

              const merged = reconcileHistoryEntries(
                serverEntries,
                pendingQueueRef.current,
                remainingLocal.map((item) => item.entry)
              );
              updateHistoryState(merged);
              saveUserCachedHistory(userId, merged);
              hasHydratedUserRef.current = true;
              setIsInitialSync(false);

              if (pendingQueueRef.current.length > 0) {
                rerunRequestedRef.current = true;
              }
            }
          } while (rerunRequestedRef.current && !isStale());
        });

        if (!isStale()) {
          hasRefreshedOn401Ref.current = false;
          hasHydratedUserRef.current = true;
          setIsInitialSync(false);
          const remaining = computePendingCount();
          setPendingCount(remaining);
          if (migrationStorageFailed) {
            setSyncStatus('error');
          } else {
            setSyncStatus(remaining === 0 ? 'synced' : 'offline');
          }
        }
      } catch (err) {
        if (isAbortError(err) || isStale()) {
          return;
        }

        needsReconcileRef.current = true;
        setIsInitialSync(false);
        setPendingCount(computePendingCount());

        if (
          isBrowserOffline() ||
          (err instanceof HistoryApiError && err.isNetworkError)
        ) {
          setSyncStatus('offline');
        } else {
          setSyncStatus('error');
          if (
            err instanceof HistoryApiError &&
            err.isAuthError &&
            !hasRefreshedOn401Ref.current &&
            refreshAuthRef.current
          ) {
            hasRefreshedOn401Ref.current = true;
            void refreshAuthRef.current();
          }
        }
      } finally {
        if (generation === sessionGenerationRef.current) {
          isFlushingRef.current = false;
          if (activeAbortControllerRef.current === controller) {
            activeAbortControllerRef.current = null;
          }
          if (activeFlushPromiseRef.current === flushPromise) {
            activeFlushPromiseRef.current = null;
          }
          if (
            rerunRequestedRef.current &&
            isMountedRef.current &&
            activeUserIdRef.current === userId
          ) {
            rerunRequestedRef.current = false;
            shouldScheduleRerun = true;
          }
        }
        resolveFlushDone();
      }

      if (shouldScheduleRerun) {
        void runSync(userId, generation);
      }
    },
    [
      applyQueueMutation,
      computePendingCount,
      refreshPendingQueueFromStorage,
      updateHistoryState,
    ]
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      sessionGenerationRef.current += 1;
      activeAbortControllerRef.current?.abort();
      activeAbortControllerRef.current = null;
      activeFlushPromiseRef.current = null;
      isFlushingRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (authStatus === 'loading') {
      return;
    }

    // Cancel any in-flight sync from a previous auth state/user
    sessionGenerationRef.current += 1;
    const generation = sessionGenerationRef.current;
    activeAbortControllerRef.current?.abort();
    activeAbortControllerRef.current = null;
    activeFlushPromiseRef.current = null;
    isFlushingRef.current = false;
    rerunRequestedRef.current = false;

    const prevUserId = prevAuthenticatedUserIdRef.current;

    if (!authenticatedUserId) {
      // Transitioning to unauthenticated or unavailable: always clear cached
      // server history for shared-device privacy (pending queue alone suffices).
      if (prevUserId) {
        clearUserCachedHistory(prevUserId);
        prevAuthenticatedUserIdRef.current = null;
        hasRefreshedOn401Ref.current = false;
        hasHydratedUserRef.current = false;
        updateHistoryState(loadLocalHistory());
      }

      activeUserIdRef.current = null;
      pendingQueueRef.current = [];
      isQueueStorageSyncedRef.current = true;
      unmigratedLocalCountRef.current = 0;
      needsReconcileRef.current = false;
      setPendingCount(0);
      setIsInitialSync(false);
      setSyncStatus('local');

      const handleLocalStorageChange = (event: StorageEvent) => {
        if (
          !isMountedRef.current ||
          activeUserIdRef.current !== null ||
          authStatusRef.current === 'loading'
        ) {
          return;
        }
        if (event.key === null || event.key === LOCAL_HISTORY_STORAGE_KEY) {
          updateHistoryState(loadLocalHistory());
        }
      };

      const triggerUnavailableRefresh = (bypassCooldown: boolean) => {
        if (
          !isMountedRef.current ||
          authStatusRef.current !== 'unavailable' ||
          !refreshAuthRef.current
        ) {
          return;
        }
        const now = Date.now();
        if (
          !bypassCooldown &&
          now - lastUnavailableRefreshAtRef.current <
            UNAVAILABLE_REFRESH_COOLDOWN_MS
        ) {
          return;
        }
        lastUnavailableRefreshAtRef.current = now;
        void refreshAuthRef.current();
      };

      const handleUnavailableOnline = () => triggerUnavailableRefresh(true);
      const handleUnavailableFocus = () => triggerUnavailableRefresh(false);
      const handleUnavailableVisibility = () => {
        if (
          typeof document !== 'undefined' &&
          document.visibilityState === 'visible'
        ) {
          triggerUnavailableRefresh(false);
        }
      };

      window.addEventListener('storage', handleLocalStorageChange);
      if (authStatus === 'unavailable' && refreshAuthRef.current) {
        window.addEventListener('online', handleUnavailableOnline);
        window.addEventListener('focus', handleUnavailableFocus);
        document.addEventListener(
          'visibilitychange',
          handleUnavailableVisibility
        );
      }

      return () => {
        window.removeEventListener('storage', handleLocalStorageChange);
        window.removeEventListener('online', handleUnavailableOnline);
        window.removeEventListener('focus', handleUnavailableFocus);
        document.removeEventListener(
          'visibilitychange',
          handleUnavailableVisibility
        );
      };
    }

    // Authenticated as `authenticatedUserId`
    const isDifferentUser =
      prevUserId !== null && prevUserId !== authenticatedUserId;
    if (isDifferentUser) {
      clearUserCachedHistory(prevUserId);
      hasRefreshedOn401Ref.current = false;
      hasHydratedUserRef.current = false;
    } else if (prevUserId === null) {
      hasHydratedUserRef.current = false;
    }

    activeUserIdRef.current = authenticatedUserId;
    prevAuthenticatedUserIdRef.current = authenticatedUserId;

    const cachedEntries = loadUserCachedHistory(authenticatedUserId);
    const unmigratedItems = loadAllLocalHistoryForMigration();
    const persistedQueue = loadUserPendingQueue(authenticatedUserId);
    pendingQueueRef.current = persistedQueue;
    isQueueStorageSyncedRef.current = true;
    unmigratedLocalCountRef.current = unmigratedItems.length;

    const optimisticEntries = reconcileHistoryEntries(
      cachedEntries,
      persistedQueue,
      unmigratedItems.map((item) => item.entry)
    );
    updateHistoryState(optimisticEntries);
    saveUserCachedHistory(authenticatedUserId, optimisticEntries);
    setPendingCount(persistedQueue.length + unmigratedItems.length);

    needsReconcileRef.current = true;
    void runSync(authenticatedUserId, generation, { forceReconcile: true });

    const handleOnline = () => {
      if (
        !isMountedRef.current ||
        generation !== sessionGenerationRef.current ||
        activeUserIdRef.current !== authenticatedUserId
      ) {
        return;
      }
      void runSync(authenticatedUserId, generation, { forceReconcile: true });
    };

    const handleOffline = () => {
      if (
        !isMountedRef.current ||
        generation !== sessionGenerationRef.current ||
        activeUserIdRef.current !== authenticatedUserId
      ) {
        return;
      }
      setIsInitialSync(false);
      setSyncStatus('offline');
    };

    const userQueueKey = getUserHistoryQueueKey(authenticatedUserId);
    const userCacheKey = getUserHistoryCacheKey(authenticatedUserId);

    const handleCrossTabStorage = (event: StorageEvent) => {
      if (
        !isMountedRef.current ||
        generation !== sessionGenerationRef.current ||
        activeUserIdRef.current !== authenticatedUserId
      ) {
        return;
      }
      if (
        event.key !== null &&
        event.key !== userQueueKey &&
        event.key !== userCacheKey &&
        event.key !== LOCAL_HISTORY_STORAGE_KEY
      ) {
        return;
      }

      const nextQueue = loadUserPendingQueue(authenticatedUserId);
      const nextUnmigrated = loadAllLocalHistoryForMigration();
      const nextCache = loadUserCachedHistory(authenticatedUserId);
      pendingQueueRef.current = nextQueue;
      unmigratedLocalCountRef.current = nextUnmigrated.length;
      setPendingCount(nextQueue.length + nextUnmigrated.length);

      const merged = reconcileHistoryEntries(
        nextCache,
        nextQueue,
        nextUnmigrated.map((item) => item.entry)
      );
      updateHistoryState(merged);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('storage', handleCrossTabStorage);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('storage', handleCrossTabStorage);
      activeUserIdRef.current = null;
      sessionGenerationRef.current += 1;
      activeAbortControllerRef.current?.abort();
      activeAbortControllerRef.current = null;
      activeFlushPromiseRef.current = null;
      isFlushingRef.current = false;
      rerunRequestedRef.current = false;
    };
  }, [authStatus, authenticatedUserId, runSync, updateHistoryState]);

  const addEntry = useCallback(
    (entry: Omit<SpinEntry, 'id' | 'ts'>) => {
      const sanitizedInput = sanitizeNewSpinEntryInput(entry);
      const newEntry: SpinEntry = {
        ...sanitizedInput,
        id: generateId(),
        ts: Date.now(),
      };

      const userId = activeUserIdRef.current;
      if (!userId) {
        // Always read/write anonymous storage directly so an in-memory
        // authenticated history during a `loading` transition can never leak
        // into `vibe-spin:history`.
        const nextAnonymous = [newEntry, ...loadLocalHistory()].slice(
          0,
          MAX_HISTORY_ENTRIES
        );
        saveLocalHistory(nextAnonymous);

        const nextDisplayed = [
          newEntry,
          ...historyRef.current.filter((item) => item.id !== newEntry.id),
        ].slice(0, MAX_HISTORY_ENTRIES);
        updateHistoryState(nextDisplayed);
        return;
      }

      const nextHistory = [
        newEntry,
        ...historyRef.current.filter((item) => item.id !== newEntry.id),
      ].slice(0, MAX_HISTORY_ENTRIES);
      updateHistoryState(nextHistory);
      saveUserCachedHistory(userId, nextHistory);

      applyQueueMutation(userId, (q) =>
        enqueueHistoryOperation(q, createUpsertOperation(newEntry))
      );
      setPendingCount(computePendingCount());

      void runSync(userId, sessionGenerationRef.current, {
        forceReconcile: needsReconcileRef.current,
      });
    },
    [applyQueueMutation, computePendingCount, runSync, updateHistoryState]
  );

  const deleteEntry = useCallback(
    (id: string) => {
      const normalizedId = id.trim();
      if (!normalizedId) {
        return;
      }

      const userId = activeUserIdRef.current;
      if (!userId) {
        const existingAnonymous = loadLocalHistory();
        const nextAnonymous = existingAnonymous.filter(
          (item) => item.id !== normalizedId
        );
        if (nextAnonymous.length === 0) {
          if (
            existingAnonymous.length > 0 ||
            prevAuthenticatedUserIdRef.current === null
          ) {
            clearLocalHistoryStorage();
          }
        } else {
          saveLocalHistory(nextAnonymous);
        }

        if (
          authStatusRef.current === 'loading' &&
          prevAuthenticatedUserIdRef.current !== null
        ) {
          mutateUserPendingQueue(prevAuthenticatedUserIdRef.current, (q) =>
            enqueueHistoryOperation(q, createDeleteOperation(normalizedId))
          );
        }

        const nextDisplayed = historyRef.current.filter(
          (item) => item.id !== normalizedId
        );
        updateHistoryState(nextDisplayed);
        return;
      }

      removeLocalHistoryEntriesByIds(new Set([normalizedId]));
      unmigratedLocalCountRef.current =
        loadAllLocalHistoryForMigration().length;

      const nextHistory = historyRef.current.filter(
        (item) => item.id !== normalizedId
      );
      updateHistoryState(nextHistory);
      saveUserCachedHistory(userId, nextHistory);

      applyQueueMutation(userId, (q) =>
        enqueueHistoryOperation(q, createDeleteOperation(normalizedId))
      );
      setPendingCount(computePendingCount());

      void runSync(userId, sessionGenerationRef.current, {
        forceReconcile: needsReconcileRef.current,
      });
    },
    [applyQueueMutation, computePendingCount, runSync, updateHistoryState]
  );

  const clearHistory = useCallback(() => {
    const userId = activeUserIdRef.current;
    if (!userId) {
      updateHistoryState([]);
      clearLocalHistoryStorage();
      if (
        authStatusRef.current === 'loading' &&
        prevAuthenticatedUserIdRef.current !== null
      ) {
        mutateUserPendingQueue(prevAuthenticatedUserIdRef.current, (q) =>
          enqueueHistoryOperation(q, createClearOperation())
        );
      }
      return;
    }

    // Clear any unmigrated anonymous entries currently shown alongside synced history
    clearLocalHistoryStorage();
    unmigratedLocalCountRef.current = 0;
    hasHydratedUserRef.current = true;
    setIsInitialSync(false);

    updateHistoryState([]);
    saveUserCachedHistory(userId, []);

    applyQueueMutation(userId, (q) =>
      enqueueHistoryOperation(q, createClearOperation())
    );
    setPendingCount(computePendingCount());

    void runSync(userId, sessionGenerationRef.current, {
      forceReconcile: needsReconcileRef.current,
    });
  }, [applyQueueMutation, computePendingCount, runSync, updateHistoryState]);

  const syncNow = useCallback(async (): Promise<void> => {
    const userId = activeUserIdRef.current;
    if (!userId) {
      return;
    }
    await runSync(userId, sessionGenerationRef.current, {
      forceReconcile: true,
    });
  }, [runSync]);

  return {
    history,
    addEntry,
    deleteEntry,
    clearHistory,
    syncStatus,
    pendingCount,
    isSyncing: syncStatus === 'syncing',
    isInitialSync,
    syncNow,
  };
}
