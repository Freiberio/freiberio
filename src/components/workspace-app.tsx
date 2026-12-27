/**
 * @file Unlocked workspace coordinator. WorkspacePage and AccountPage key this shell by
 * destination. Share a view and dialog selection across the active screen,
 * header and sidebar. See docs/architecture.md#workspace-screens.
 */

"use client";

import { useMemo, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import type { WorkspaceSection } from "@/lib/routes";
import { Bank } from "./bank";
import { BusinessProfileForm } from "./business-profile";
import { Expenses } from "./expenses";
import { HomeDashboard } from "./home-dashboard";
import { Invoices } from "./invoices";
import { useLanguage } from "./language-provider";
import { useUnsavedChanges } from "./navigation";
import { Taxes } from "./taxes";
import { TimeEntryBar } from "./time-entry-bar";
import { WorkspaceBackups } from "./workspace-backups";
import { AddDirectoryItem, Directory } from "./workspace/directory";
import { ReportExport, ReportFilters } from "./workspace/report-filters";
import { TimeEntries } from "./workspace/time-entries";
import {
  ReportSummary,
  TrackerOnboarding,
  TrackerSummary,
} from "./workspace/time-summary";
import { useWorkspaceView } from "./workspace/use-workspace-view";
import { useWorkspaceData } from "./workspace/use-workspace-data";
import {
  useEntryMode,
  useRunningSeconds,
  useWorkspaceClock,
} from "./workspace/use-workspace-clock";
import {
  useWorkspaceDialogs,
  WorkspaceDialogs,
} from "./workspace/workspace-dialog";
import { WorkspaceHeader } from "./workspace/workspace-header";
import { WorkspaceLoading } from "./workspace/workspace-loading";
import {
  WorkspaceHeading,
  WorkspaceSidebar,
} from "./workspace/workspace-navigation";

/**
 * Connect the selected section to the unlocked workspace. Periodic, focus and storage
 * refreshes can replace list data while a modal still holds its original selection.
 */
export function WorkspaceApp({
  user,
  section: tab,
  children,
  invoiceId,
  newInvoice = false,
  taxReview = false,
}: {
  user: { name: string; email: string };
  section: WorkspaceSection;
  children?: React.ReactNode;
  invoiceId?: string;
  newInvoice?: boolean;
  taxReview?: boolean;
}) {
  const { t, errorText } = useLanguage();
  const [mobile, setMobile] = useState(false);
  const [clientFilter, setClientFilter] = useState("");
  const [invoiceDirty, setInvoiceDirty] = useState(false);
  const resetTaskFilters = useRef<(() => void) | null>(null);
  useUnsavedChanges(invoiceDirty, t("Discard unsaved invoice draft changes?"));

  const now = useWorkspaceClock();
  const view = useWorkspaceView(tab, now);
  const { entryMode, changeEntryMode } = useEntryMode();
  const workspace = useWorkspaceData(view.query, () =>
    changeEntryMode("timer"),
  );
  const { data, busy, loading, error, notice, refresh, clearError } = workspace;
  const runningSeconds = useRunningSeconds(tab, taxReview, now, data?.running);
  const dialogs = useWorkspaceDialogs(clearError);
  const actions = { busy, mutate: workspace.mutate, open: dialogs.open };

  // Keep the finance view stable during clock ticks and unrelated UI changes.
  const finance = useMemo(
    () => data?.finance && { ...data.finance, clients: data.clients },
    [data],
  );
  const activeClients =
    data?.clients.filter((client) => !client.archived) ?? [];
  const activeProjects =
    data?.projects.filter(
      (project) => !project.archived && !project.client.archived,
    ) ?? [];
  const directory = tab === "projects" || tab === "clients";

  function renderScreen() {
    const pending = loading && !error ? <WorkspaceLoading /> : null;
    switch (tab) {
      case "home":
        return (
          <HomeDashboard name={user.name} refreshKey={workspace.refreshKey} />
        );
      case "bank":
      case "taxes":
      case "expenses":
        if (!finance) return pending;
        if (tab === "bank")
          return (
            <Bank
              data={finance}
              refresh={refresh}
              resetFilters={resetTaskFilters}
            />
          );
        if (tab === "taxes")
          return (
            <Taxes
              data={finance}
              refresh={refresh}
              review={taxReview}
              resetFilters={resetTaskFilters}
            />
          );
        return <Expenses data={finance} refresh={refresh} />;
      case "account":
        return children;
      case "backups":
        return <WorkspaceBackups owner={user.email} />;
      case "invoices":
        if (!data) return pending;
        return (
          <Invoices
            clients={data.clients}
            defaultCurrencyCode={data.defaultCurrencyCode ?? "GBP"}
            mode={invoiceId ? "edit" : newInvoice ? "new" : "list"}
            invoiceId={invoiceId}
            onDirtyChange={setInvoiceDirty}
            onChanged={workspace.onChanged}
          />
        );
      case "business":
        return (
          <BusinessProfileForm onSaved={workspace.onChanged}>
            {children}
          </BusinessProfileForm>
        );
      case "tracker":
        return (
          <>
            <TimeEntryBar
              projects={activeProjects}
              mode={entryMode}
              onModeChange={changeEntryMode}
              running={data?.running}
              runningSeconds={runningSeconds}
              saveError={error}
              busy={busy}
              onSave={actions.mutate}
            />
            <TrackerSummary
              data={data}
              now={now}
              runningSeconds={runningSeconds}
              weekStart={view.weekStart}
            />
            {!loading && !activeProjects.length && (
              <TrackerOnboarding
                hasClients={!!activeClients.length}
                open={dialogs.open}
              />
            )}
            <TimeEntries
              report={false}
              data={data}
              now={now}
              loading={loading}
              actions={actions}
              view={view}
            />
          </>
        );
      case "reports":
        if (!data) return pending;
        return (
          <>
            <ReportFilters
              filters={view.filters}
              onChange={view.changeFilters}
              clients={data.clients}
              projects={data.projects}
            />
            <ReportSummary data={data} />
            <TimeEntries
              report
              data={data}
              now={now}
              loading={loading}
              actions={actions}
              view={view}
            />
          </>
        );
      case "clients":
      case "projects":
        if (!data) return pending;
        return (
          <Directory
            tab={tab}
            data={data}
            activeClients={activeClients}
            activeProjects={activeProjects}
            clientFilter={clientFilter}
            setClientFilter={setClientFilter}
            actions={actions}
          />
        );
    }
  }

  return (
    <div className="app-shell">
      <WorkspaceSidebar
        tab={tab}
        user={user}
        mobile={mobile}
        closeMenu={() => setMobile(false)}
        running={!!data?.running}
        counts={data}
        resetTasks={() => resetTaskFilters.current?.()}
        onSignOut={workspace.signOut}
        onReportIssue={dialogs.reportIssue}
      />
      <div className="main-shell">
        <WorkspaceHeader
          now={now}
          owner={user.email}
          openMenu={() => setMobile(true)}
          refreshing={loading || busy}
          onRefresh={workspace.refreshManually}
        />
        <main className="main-content">
          {tab !== "home" && !view.financePage && (
            <WorkspaceHeading
              tab={tab}
              clientCount={activeClients.length}
              projectCount={activeProjects.length}
            >
              {tab === "reports" && (
                <ReportExport query={view.query} onError={workspace.setError} />
              )}
              {directory && (
                <AddDirectoryItem
                  tab={tab}
                  canCreateProject={!!activeClients.length}
                  open={dialogs.open}
                />
              )}
            </WorkspaceHeading>
          )}
          {error && !dialogs.modal && (
            <div className="error-message workspace-error" role="alert">
              {errorText(error)}
              <button
                className="icon-button"
                aria-label={t("Dismiss error")}
                onClick={clearError}
              >
                <X size={16} />
              </button>
            </div>
          )}
          {renderScreen()}
        </main>
      </div>
      {notice && (
        <div className="toast" role="status">
          <Check size={17} />
          {errorText(notice)}
        </div>
      )}
      <WorkspaceDialogs
        dialogs={dialogs}
        data={data}
        defaultClient={activeClients.find(
          (client) => client.id === clientFilter,
        )}
        actions={actions}
        error={error}
        clearError={clearError}
      />
    </div>
  );
}
