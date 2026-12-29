import { create } from 'zustand';
import type { DocumentSummary } from '../core/types';
export type CloudSyncPhase = 'signed_out' | 'paused' | 'waiting' | 'syncing' | 'offline' | 'error' | 'conflict' | 'synced';
export const CLOUD_SYNC_SETTING = 'webcad.cloudSync.enabled';
const lastSyncKey = (accountId: string) => `webcad.cloudSync.lastSyncedAt.${accountId}`;
export interface CloudSyncState {
  enabled: boolean;
  accountId: string | null;
  phase: CloudSyncPhase;
  pending: number;
  currentDocId: string | null;
  lastSyncedAt: number | null;
  error: string | null;
  conflicts: string[];
  remoteChanges: string[];
  updateAvailable: DocumentSummary | null;
  setEnabled(enabled: boolean): void;
  setAccount(id: string | null): void;
  retry(id?: string): void;
}
const enabled = (() => {
  try {
    return localStorage.getItem(CLOUD_SYNC_SETTING) !== '0';
  } catch {
    return true;
  }
})();
export const useCloudSync = create<CloudSyncState>((set, get) => ({
  enabled,
  accountId: null,
  phase: 'signed_out',
  pending: 0,
  currentDocId: null,
  lastSyncedAt: null,
  error: null,
  conflicts: [],
  remoteChanges: [],
  updateAvailable: null,
  setEnabled(value) {
    try {
      localStorage.setItem(CLOUD_SYNC_SETTING, value ? '1' : '0');
    } catch {
      /* Optional persistence. */
    }
    set({ enabled: value, updateAvailable: null, phase: !get().accountId ? 'signed_out' : value ? 'waiting' : 'paused' });
  },
  setAccount(id) {
    if (get().accountId === id) return;
    let lastSyncedAt: number | null = null;
    if (id) {
      try {
        const saved = Number(localStorage.getItem(lastSyncKey(id)));
        if (Number.isFinite(saved) && saved > 0) lastSyncedAt = saved;
      } catch {
        /* The sync queue still works without localStorage. */
      }
    }
    set({
      pending: 0,
      lastSyncedAt,
      accountId: id,
      phase: !id ? 'signed_out' : get().enabled ? 'waiting' : 'paused',
      error: null,
      conflicts: [],
      remoteChanges: [],
      updateAvailable: null,
      currentDocId: null,
    });
  },
  retry(id) {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('webcad:sync-retry', { detail: id }));
  },
}));

export function recordCloudSync(accountId: string) {
  if (useCloudSync.getState().accountId !== accountId) return;
  const lastSyncedAt = Date.now();
  try {
    localStorage.setItem(lastSyncKey(accountId), String(lastSyncedAt));
  } catch {
    /* The current tab can still display the time. */
  }
  useCloudSync.setState({ lastSyncedAt });
}
