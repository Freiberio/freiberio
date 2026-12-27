/**
 * @file One clock drives Tracker dates, the header, elapsed time and tab title.
 * The entry preference is device-local and carries no timer or project data.
 */

import { useEffect, useState } from "react";
import type { WorkspaceSection } from "@/lib/routes";
import { formatDuration, type Entry } from "@/lib/types";
import { useLanguage } from "../language-provider";
import type { TimeEntryMode } from "../time-entry-bar";
import { sectionTitles } from "./workspace-navigation";

const entryModeStorageKey = "freiberio-entry-mode";

/** Continuing a previous entry also selects timer mode on the next visit. */
export function useEntryMode() {
  const [entryMode, setEntryMode] = useState<TimeEntryMode>("manual");

  useEffect(() => {
    try {
      const saved = localStorage.getItem(entryModeStorageKey);
      if (saved === "manual" || saved === "timer") setEntryMode(saved);
    } catch {
      // Manual entry remains available when browser storage is blocked.
    }
  }, []);

  function changeEntryMode(next: TimeEntryMode) {
    setEntryMode(next);
    try {
      localStorage.setItem(entryModeStorageKey, next);
    } catch {
      // Keep the selected mode for this visit when storage is unavailable.
    }
  }
  return { entryMode, changeEntryMode };
}

/** Read the device clock after mount. A sleeping tab can miss many ticks. */
export function useWorkspaceClock() {
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const intervalId = setInterval(tick, 1000);
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(intervalId);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return now;
}

/** A running timer takes precedence over the current section in the title. */
export function useRunningSeconds(
  tab: WorkspaceSection,
  taxReview: boolean,
  now: number | null,
  running?: Entry | null,
) {
  const { t } = useLanguage();

  const runningSeconds =
    running && now
      ? Math.max(
          0,
          Math.floor((now - new Date(running.startedAt).getTime()) / 1000),
        )
      : 0;

  useEffect(() => {
    document.title = running
      ? `${formatDuration(runningSeconds)} · Freiberio`
      : `Freiberio · ${t(taxReview ? "Tax review" : sectionTitles[tab])}`;
  }, [running, runningSeconds, tab, taxReview, t]);
  return runningSeconds;
}
