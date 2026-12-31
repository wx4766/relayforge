import { useCallback, useEffect, useRef, useState } from 'react';

interface CacheEntry {
  data: unknown;
  at: number;
}

/** Small stale-while-revalidate cache shared by every console view. */
const cache = new Map<string, CacheEntry>();
const invalidationListeners = new Set<(prefix: string) => void>();

export function invalidateQuery(prefix?: string): void {
  if (!prefix) {
    cache.clear();
  } else {
    for (const key of cache.keys()) {
      if (key.startsWith(prefix)) cache.delete(key);
    }
  }
  for (const listener of invalidationListeners) listener(prefix ?? '');
}

export function peekQuery<T>(key: string): T | undefined {
  return cache.get(key)?.data as T | undefined;
}

export interface AsyncState<T> {
  data: T | undefined;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  setData: (updater: T | ((current: T | undefined) => T | undefined)) => void;
}

export interface UseAsyncOptions {
  enabled?: boolean;
  pollMs?: number;
  staleMs?: number;
}

function toMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return '请求失败';
}

/**
 * Cached async data with visibility-aware polling and AbortController cleanup.
 * Polling is a hint only — REST remains authoritative (ADR-0011).
 */
export function useAsyncData<T>(
  key: string,
  fetcher: (signal: AbortSignal) => Promise<T>,
  options: UseAsyncOptions = {},
): AsyncState<T> {
  const { enabled = true, pollMs = 0, staleMs = 12_000 } = options;
  const [data, setDataState] = useState<T | undefined>(() => peekQuery<T>(key));
  const [loading, setLoading] = useState<boolean>(() => !cache.has(key) && enabled);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const tickRef = useRef(0);

  const load = useCallback(
    async (quiet: boolean) => {
      if (!enabled) return;
      const controller = new AbortController();
      const tick = ++tickRef.current;
      const cached = cache.get(key);
      if (!cached && !quiet) setLoading(true);
      if (cached) setRefreshing(true);
      try {
        const result = await fetcherRef.current(controller.signal);
        if (tick !== tickRef.current) return;
        cache.set(key, { data: result, at: Date.now() });
        setDataState(result);
        setError(null);
      } catch (err) {
        if (controller.signal.aborted || tick !== tickRef.current) return;
        setError(toMessage(err));
      } finally {
        if (tick === tickRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [enabled, key],
  );

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < staleMs) {
      setDataState(cached.data as T);
      setLoading(false);
      void load(true);
    } else {
      void load(false);
    }
  }, [enabled, key, load, staleMs]);

  useEffect(() => {
    if (!enabled || !pollMs) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, pollMs);
    return () => window.clearInterval(timer);
  }, [enabled, pollMs, load]);

  useEffect(() => {
    const onInvalidate = (prefix: string) => {
      if (!prefix || key.startsWith(prefix)) void load(true);
    };
    invalidationListeners.add(onInvalidate);
    return () => {
      invalidationListeners.delete(onInvalidate);
    };
  }, [key, load]);

  const setData = useCallback(
    (updater: T | ((current: T | undefined) => T | undefined)) => {
      setDataState((current) => {
        const next =
          typeof updater === 'function'
            ? (updater as (c: T | undefined) => T | undefined)(current)
            : updater;
        if (next !== undefined) cache.set(key, { data: next, at: Date.now() });
        else cache.delete(key);
        return next;
      });
    },
    [key],
  );

  const refresh = useCallback(() => load(true), [load]);
  return { data, loading, refreshing, error, refresh, setData };
}

export interface ActionState {
  busy: boolean;
  error: string | null;
  run: (task: () => Promise<unknown>, successMessage?: string) => Promise<boolean>;
  clearError: () => void;
  setError: (message: string | null) => void;
}

/** Unified mutation runner with busy state and optional post-action invalidation. */
export function useAction(
  options: { invalidate?: string[]; onSuccess?: () => void } = {},
): ActionState {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const run = useCallback(async (task: () => Promise<unknown>, _successMessage?: string) => {
    setBusy(true);
    setError(null);
    try {
      await task();
      for (const prefix of optionsRef.current.invalidate ?? []) invalidateQuery(prefix);
      optionsRef.current.onSuccess?.();
      return true;
    } catch (err) {
      setError(toMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  return { busy, error, run, clearError: () => setError(null), setError };
}
