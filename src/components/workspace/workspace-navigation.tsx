/**
 * @file The sidebar and section headings share the same route groups.
 * WorkspaceLink handles unsaved changes. The active finance screen owns
 * its filters, so a badge can request a reset without reading those fields.
 */

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import {
  Bug,
  Calculator,
  Clock3,
  FolderKanban,
  House,
  Landmark,
  LogOut,
  ReceiptText,
  Settings,
  type LucideIcon,
} from "lucide-react";
import type { Message } from "@/lib/i18n";
import {
  workspacePaths,
  bankClassificationPath,
  taxReviewPath,
  type WorkspaceSection,
} from "@/lib/routes";
import type { ReviewCounts } from "@/lib/types";
import { Brand } from "../brand";
import { useLanguage } from "../language-provider";
import { WorkspaceLink } from "../navigation";
import { WorkspaceTabs } from "../workspace-tabs";

type NavGroup = {
  label: Message;
  Icon: LucideIcon;
  pages: [WorkspaceSection, ...WorkspaceSection[]];
};

const primaryGroups: NavGroup[] = [
  { label: "Home", Icon: House, pages: ["home"] },
  { label: "Time", Icon: Clock3, pages: ["tracker", "reports"] },
  {
    label: "Projects & Clients",
    Icon: FolderKanban,
    pages: ["projects", "clients"],
  },
  { label: "Invoices", Icon: ReceiptText, pages: ["invoices"] },
  { label: "Bookkeeping", Icon: Landmark, pages: ["bank", "expenses"] },
  { label: "Taxes", Icon: Calculator, pages: ["taxes"] },
];

const settings: NavGroup = {
  label: "Settings",
  Icon: Settings,
  pages: ["business", "backups"],
};

export const sectionTitles = {
  home: "Home",
  tracker: "Time tracker",
  reports: "Reports",
  invoices: "Invoices",
  bank: "Bank",
  taxes: "Taxes",
  expenses: "Expenses",
  projects: "Projects",
  clients: "Clients",
  business: "Business profile",
  backups: "Backups",
} as const satisfies Record<WorkspaceSection, Message>;

/** The first page in a group is its landing page, even on a sibling route. */
function groupFor(tab: WorkspaceSection) {
  return primaryGroups.find((item) => item.pages.includes(tab)) ?? settings;
}

/** Keep the main navigation visible while the first workspace read is pending. */
export function WorkspaceSidebar({
  tab,
  user,
  mobile,
  closeMenu,
  running,
  counts,
  resetTasks,
  onReportIssue,
  onSignOut,
}: {
  tab: WorkspaceSection;
  user: { name: string; email: string };
  mobile: boolean;
  closeMenu: () => void;
  running: boolean;
  counts: ReviewCounts | null;
  resetTasks: () => void;
  onReportIssue: (trigger: HTMLButtonElement) => void;
  onSignOut: () => void;
}) {
  const { t } = useLanguage();
  const router = useRouter();
  const group = groupFor(tab);

  useEffect(() => {
    // Resolve existing bookmarks once; all new navigation uses real routes.
    const legacy = window.location.hash.slice(1);
    if (Object.hasOwn(workspacePaths, legacy))
      router.replace(workspacePaths[legacy as WorkspaceSection]);
  }, [router]);

  function sidebarLink(item: NavGroup) {
    const { Icon, pages, label } = item;
    const href = workspacePaths[pages[0]];
    const selected = item === group;
    const link = (
      <WorkspaceLink
        key={href}
        href={href}
        aria-current={selected ? "location" : undefined}
        className={`nav-item ${selected ? "active" : ""} ${pages[0] === "invoices" ? "nav-divider" : ""}`}
        onClick={() => {
          if (href === window.location.pathname + window.location.search)
            closeMenu();
        }}
        onNavigate={() => closeMenu()}
      >
        <Icon size={19} aria-hidden />
        <span>{t(label)}</span>
        {pages[0] === "tracker" && running && <span className="running-dot" />}
      </WorkspaceLink>
    );
    const bookkeeping = pages[0] === "bank";
    const count = bookkeeping
      ? counts?.bankToClassify
      : pages[0] === "taxes"
        ? counts?.taxToReview
        : 0;
    if (!count) return link;
    const task = bookkeeping
      ? t(
          count === 1
            ? "Classify 1 bank transaction"
            : "Classify {count} bank transactions",
          { count },
        )
      : t(
          count === 1
            ? "Review 1 record for tax"
            : "Review {count} records for tax",
          { count },
        );
    const target = bookkeeping ? bankClassificationPath() : taxReviewPath;

    function openTasks() {
      closeMenu();
      if (
        window.location.pathname !==
        (bookkeeping ? workspacePaths.bank : taxReviewPath)
      )
        return;

      // This count includes tasks hidden by a search or transaction link.
      resetTasks();
      if (
        window.location.hash &&
        target === window.location.pathname + window.location.search
      )
        window.history.pushState(null, "", target);
      window.scrollTo(0, 0);
    }

    return (
      <div key={href} className="nav-with-count">
        {link}
        <WorkspaceLink
          className="nav-count"
          href={target}
          title={task}
          aria-label={task}
          onReselect={openTasks}
          onNavigate={openTasks}
        >
          <span>{count}</span>
        </WorkspaceLink>
      </div>
    );
  }

  return (
    <>
      <aside className={`sidebar ${mobile ? "mobile-open" : ""}`}>
        <Brand />
        <nav>{primaryGroups.map(sidebarLink)}</nav>
        <div className="sidebar-bottom">
          {sidebarLink(settings)}
          <WorkspaceLink className="nav-item" href="/account">
            {t("Account access")}
          </WorkspaceLink>
          <button
            className="nav-item"
            type="button"
            aria-haspopup="dialog"
            onClick={(event) => onReportIssue(event.currentTarget)}
          >
            <Bug size={19} aria-hidden="true" />
            <span>{t("Report an issue")}</span>
          </button>
          <div className="account">
            <span className="user-avatar">
              {user.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="account-name">
              {user.name}
              <small title={user.email}>{user.email}</small>
            </span>
            <button
              className="icon-button"
              aria-label={t("Sign out")}
              title={t("Sign out")}
              onClick={onSignOut}
            >
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </aside>
      {mobile && (
        <button
          className="mobile-backdrop"
          aria-label={t("Close navigation")}
          onClick={closeMenu}
        />
      )}
    </>
  );
}

/** Finance pages provide their own headings and counts, including the asset register. */
export function WorkspaceHeading({
  tab,
  clientCount,
  projectCount,
  children,
}: {
  tab: WorkspaceSection;
  clientCount: number;
  projectCount: number;
  children?: React.ReactNode;
}) {
  const { t } = useLanguage();
  const group = groupFor(tab);
  return (
    <>
      <div
        className={
          tab === "reports" ? "page-heading reports-heading" : "page-heading"
        }
      >
        <h1>{t(group.label)}</h1>
        {children}
      </div>
      {group.pages.length > 1 && (
        <WorkspaceTabs
          label={t(group.label)}
          current={workspacePaths[tab]}
          links={group.pages.map((id) => ({
            label: sectionTitles[id],
            href: workspacePaths[id],
            count:
              id === "clients"
                ? clientCount
                : id === "projects"
                  ? projectCount
                  : undefined,
          }))}
        />
      )}
    </>
  );
}
