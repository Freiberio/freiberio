/**
 * @file Read the unlocked view and coordinate workspace edits. Only the
 * vault client publishes encrypted changes. Refresh replaces list data
 * without replacing an open form. See docs/architecture.md#workspace-screens.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";
import type { Message } from "@/lib/i18n";
import type { Data } from "@/lib/types";
import { lockVault } from "@/lib/vault/client";
import { conflictMessage, retryEditMessage } from "@/lib/vault/format";
import { readLocal, writeLocal, type WorkspaceEdit } from "@/lib/vault/local";
import { useNavigationGuard } from "../navigation";

/** Send a wake-up timestamp only. Other tabs read their own authenticated snapshot. */
function signalOtherTabs() {
  try {
    localStorage.setItem("freiberio-refresh", String(Date.now()));
  } catch {
    // When storage is unavailable, focus and periodic reads still refresh the view.
  }
}

function savedMessage(action: WorkspaceEdit["action"]): Message {
  switch (action) {
    case "start":
      return "Timer started";
    case "stop":
      return "Time saved";
    case "manual":
      return "Time added";
    case "delete-entry":
      return "Entry deleted";
    default:
      return "Changes saved";
  }
}

/**
 * Debounce view changes and manual refreshes. Background reads leave the
 * current screen interactive. The request ID orders reads within this hook,
 * independently of the vault revision that protects a write.
 */
export function useWorkspaceData(query: string, onTimerStart: () => void) {
  const navigation = useNavigationGuard();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const latestFetch = useRef(0);

  const refresh = useCallback(async () => {
    // A focus or storage event can supersede an earlier filter request.
    // Only the latest response may replace this view or dismiss its loader.
    const requestId = ++latestFetch.current;
    try {
      const response = await readLocal("workspace", query);
      if (response.status === 401) {
        window.location.assign("/signin");
        return;
      }
      const body = await response.json();
      if (requestId !== latestFetch.current) return;
      if (!response.ok) throw new Error(body.error);
      setData(body);
    } catch (cause) {
      if (requestId === latestFetch.current)
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not load your workspace.",
        );
    } finally {
      if (requestId === latestFetch.current) setLoading(false);
    }
  }, [query]);

  // A save started on Sunday can finish after Monday's read has queued.
  // Its follow-up read must use the current view or it can put Sunday back.
  const refreshAfterWrite = useRef(refresh);
  useEffect(() => {
    refreshAfterWrite.current = refresh;
    setLoading(true);
    const delay = setTimeout(() => void refresh(), 200);
    return () => clearTimeout(delay);
  }, [refresh, refreshKey]);

  useEffect(() => {
    const tick = () => void refresh();
    const interval = setInterval(tick, 30000);
    window.addEventListener("focus", tick);
    window.addEventListener("storage", tick);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", tick);
      window.removeEventListener("storage", tick);
    };
  }, [refresh]);

  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timeout);
  }, [notice]);

  function clearError() {
    setError("");
  }

  /** HomeDashboard also watches the key and refreshes its own aggregates. */
  function refreshManually() {
    clearError();
    setRefreshKey((n) => n + 1);
  }

  /** Invoice and profile editors have already saved. Notify other tabs immediately. */
  function onChanged() {
    void refresh();
    signalOtherTabs();
  }

  /**
   * Tracker and directory forms wait for a read after a successful write.
   * A read error is displayed separately. Returning false for that error
   * would invite a second submission of a command that already succeeded.
   */
  async function mutate(body: WorkspaceEdit): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    clearError();
    try {
      const response = await writeLocal("workspace", body);
      const result = await response.json();
      if (response.status === 409 && result.error === conflictMessage) {
        // Refresh the view without discarding the form or replaying a command.
        // Another save will check the original fields against this new snapshot.
        setError(retryEditMessage);
        await refreshAfterWrite.current();
        return false;
      }
      if (!response.ok) throw new Error(result.error || "Unable to save.");
      if (body.action === "start") onTimerStart();
      await refreshAfterWrite.current();
      signalOtherTabs();
      setNotice(savedMessage(body.action));
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Sign-out shares the save guard. Manual lock remains available during a write. */
  async function signOut() {
    if (busy || !navigation.confirmLeave()) return;
    setBusy(true);
    try {
      const result = await authClient.signOut();
      if (result.error) throw new Error(result.error.message);
      navigation.clear();
      lockVault();
      window.location.assign("/signin");
    } catch {
      setError("Could not sign out. Please try again.");
      setBusy(false);
    }
  }

  return {
    data,
    loading,
    refresh,
    refreshKey,
    refreshManually,
    onChanged,
    busy,
    mutate,
    signOut,
    error,
    setError,
    clearError,
    notice,
  };
}
