/**
 * @file Controls shared by all unlocked screens. Refresh is disabled during
 * saves. Lock remains available and clears the unlocked view immediately.
 */

import { CalendarDays, LockKeyhole, Menu, RotateCcw } from "lucide-react";
import { lockVault } from "@/lib/vault/client";
import { useLanguage } from "../language-provider";
import { LanguageSwitcher } from "../language-switcher";
import { useNavigationGuard } from "../navigation";
import { ThemeToggle } from "../theme-toggle";
import { BackupReminder } from "../workspace-backups";

export function WorkspaceHeader({
  now,
  owner,
  openMenu,
  refreshing,
  onRefresh,
}: {
  now: number | null;
  owner: string;
  openMenu: () => void;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const { t, dateLocale } = useLanguage();
  const navigation = useNavigationGuard();
  return (
    <header className="topbar">
      <div>
        <button
          className="icon-button mobile-menu"
          aria-label={t("Open navigation")}
          onClick={openMenu}
        >
          <Menu size={20} />
        </button>
        <span className="top-date">
          <CalendarDays size={15} />
          {now
            ? new Date(now).toLocaleDateString(dateLocale, {
                weekday: "short",
                day: "numeric",
                month: "short",
                year: "numeric",
              })
            : null}
        </span>
      </div>
      <BackupReminder owner={owner} />
      <div className="topbar-actions">
        <button
          className="icon-button"
          aria-label={t("Refresh workspace")}
          title={t("Refresh workspace")}
          disabled={refreshing}
          onClick={onRefresh}
        >
          <RotateCcw size={18} />
        </button>
        <button
          className="icon-button"
          aria-label={t("Lock workspace")}
          title={t("Lock workspace")}
          onClick={() => {
            if (navigation.confirmLeave()) {
              navigation.clear();
              lockVault();
            }
          }}
        >
          <LockKeyhole size={18} />
        </button>
        <LanguageSwitcher />
        <ThemeToggle />
      </div>
    </header>
  );
}
