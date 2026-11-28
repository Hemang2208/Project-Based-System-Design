"use client";

import { useCallback, useSyncExternalStore } from "react";

const STATE_EVENT = "handbook:state-change";
const EMPTY_LIST: string[] = [];

type StoredEvent = CustomEvent<{ key: string; value: unknown }>;
type Snapshot = { raw: string | null; value: unknown };

const snapshots = new Map<string, Snapshot>();

function subscribe(key: string, onChange: () => void): () => void {
  const onCustomEvent = (event: Event) => {
    const detail = (event as StoredEvent).detail;
    if (detail?.key !== key) return;
    snapshots.set(key, {
      raw: JSON.stringify(detail.value),
      value: detail.value,
    });
    onChange();
  };

  const onStorage = (event: StorageEvent) => {
    if (event.key !== key) return;
    snapshots.delete(key);
    onChange();
  };

  window.addEventListener(STATE_EVENT, onCustomEvent);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(STATE_EVENT, onCustomEvent);
    window.removeEventListener("storage", onStorage);
  };
}

function getSnapshot<T>(key: string, initialValue: T): T {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    raw = null;
  }

  const cached = snapshots.get(key);
  if (cached && cached.raw === raw) return cached.value as T;

  let value = initialValue;
  if (raw !== null) {
    try {
      value = JSON.parse(raw) as T;
    } catch {
      value = initialValue;
    }
  }

  snapshots.set(key, { raw, value });
  return value;
}

function noopSubscribe(): () => void {
  return () => undefined;
}

function useHydrated(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}

export function usePersistentState<T>(key: string, initialValue: T) {
  const value = useSyncExternalStore(
    useCallback((onChange) => subscribe(key, onChange), [key]),
    useCallback(() => getSnapshot(key, initialValue), [key, initialValue]),
    useCallback(() => initialValue, [initialValue]),
  );

  const update = useCallback(
    (next: T | ((previous: T) => T)) => {
      const current = getSnapshot(key, initialValue);
      const resolved =
        typeof next === "function"
          ? (next as (previous: T) => T)(current)
          : next;

      try {
        const raw = JSON.stringify(resolved);
        window.localStorage.setItem(key, raw);
        snapshots.set(key, { raw, value: resolved });
        window.dispatchEvent(
          new CustomEvent(STATE_EVENT, { detail: { key, value: resolved } }),
        );
      } catch {
        snapshots.set(key, { raw: null, value: resolved });
        window.dispatchEvent(
          new CustomEvent(STATE_EVENT, { detail: { key, value: resolved } }),
        );
      }
    },
    [key, initialValue],
  );

  return { value, update, hydrated: useHydrated() };
}

function toggleInList(list: string[], value: string): string[] {
  return list.includes(value)
    ? list.filter((item) => item !== value)
    : [...list, value];
}

export function useProgress() {
  const completed = usePersistentState<string[]>("phb:completed:v1", EMPTY_LIST);
  const bookmarks = usePersistentState<string[]>("phb:bookmarks:v1", EMPTY_LIST);

  const toggleCompleted = useCallback(
    (href: string) => completed.update((list) => toggleInList(list, href)),
    [completed],
  );

  const toggleBookmark = useCallback(
    (href: string) => bookmarks.update((list) => toggleInList(list, href)),
    [bookmarks],
  );

  return {
    completed: completed.value,
    bookmarks: bookmarks.value,
    hydrated: completed.hydrated && bookmarks.hydrated,
    toggleCompleted,
    toggleBookmark,
    isComplete: (href: string) => completed.value.includes(href),
    isBookmarked: (href: string) => bookmarks.value.includes(href),
  };
}
