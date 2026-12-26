/**
 * @file Route client, project and entry edits to the existing forms and
 * confirm archive or delete commands. Finance drawers and the invoice editor
 * own their own drafts and navigation guards.
 */

import { useEffect, useRef, useState } from "react";
import type { Message } from "@/lib/i18n";
import type { Client, Data, Entry, Project } from "@/lib/types";
import type { WorkspaceEdit } from "@/lib/vault/local";
import { Dialog, revealField } from "../dialog";
import { ClientForm, ProjectForm, EntryForm } from "../forms";
import { useLanguage } from "../language-provider";
import { ReportIssueDialog } from "../report-issue";

/**
 * Retain the item the user opened across list refreshes. The vault compares
 * that baseline with the current row when the edit reaches the queue.
 */
type Modal =
  | { kind: "client"; item?: Client }
  | { kind: "project"; item?: Project }
  | { kind: "entry"; item?: Entry }
  | {
      kind: "archive";
      action: "archive-project" | "archive-client";
      item: Client | Project;
    }
  | { kind: "delete"; item: Entry };

/** Commands shared by the directory and time screens. A failed edit leaves the form open. */
export type WorkspaceActions = {
  busy: boolean;
  mutate: (body: WorkspaceEdit) => Promise<boolean>;
  open: (modal: Modal) => void;
};

function dialogTitle(modal: Modal): Message {
  switch (modal.kind) {
    case "client":
      return modal.item ? "Edit client" : "Add a client";
    case "project":
      return modal.item ? "Edit project" : "Add a project";
    case "entry":
      return modal.item ? "Edit time entry" : "Add time manually";
    case "archive":
      return modal.action === "archive-client"
        ? "Archive client"
        : "Archive project";
    case "delete":
      return "Delete time entry?";
  }
}

/** Keep the issue trigger for focus return and hold form selections across reads. */
export function useWorkspaceDialogs(clearError: () => void) {
  const [modal, setModal] = useState<Modal | null>(null);
  const [issueTrigger, reportIssue] = useState<HTMLButtonElement | null>(null);

  function open(next: Modal) {
    clearError();
    setModal(next);
  }

  function closeIssue() {
    reportIssue(null);
    requestAnimationFrame(() => issueTrigger?.focus());
  }

  function dismiss() {
    setModal(null);
  }

  return { modal, open, dismiss, issueTrigger, reportIssue, closeIssue };
}

/** Archive and delete share a busy guard and close only after a successful command. */
function ConfirmAction({
  modal,
  actions,
  close,
  dismiss,
}: {
  modal: Extract<Modal, { kind: "archive" | "delete" }>;
  actions: WorkspaceActions;
  close: () => void;
  dismiss: () => void;
}) {
  const { t } = useLanguage();
  const archive = modal.kind === "archive";

  async function confirm() {
    const saved = await actions.mutate(
      archive
        ? { action: modal.action, id: modal.item.id, archived: true }
        : { action: "delete-entry", id: modal.item.id, original: modal.item },
    );
    if (saved) dismiss();
  }

  return (
    <>
      {archive ? (
        <>
          <strong>{modal.item.name}</strong>
          <p className="delete-text">
            {t(
              "Archiving keeps historical time and reports intact. Archived clients and projects cannot be used for new timers.",
            )}
          </p>
        </>
      ) : (
        <p className="delete-text">
          {t("“{description}” will be permanently deleted.", {
            description: modal.item.description,
          })}
          {!modal.item.endedAt
            ? t(" This will also stop the running timer.")
            : ""}
        </p>
      )}
      <footer className="modal-footer">
        <button className="button secondary" onClick={close}>
          {t("Cancel")}
        </button>
        <button
          className={archive ? "button primary" : "button danger"}
          disabled={actions.busy}
          onClick={confirm}
        >
          {t(archive ? dialogTitle(modal) : "Delete entry")}
        </button>
      </footer>
    </>
  );
}

export function WorkspaceDialogs({
  dialogs,
  data,
  defaultClient,
  actions,
  error,
  clearError,
}: {
  dialogs: ReturnType<typeof useWorkspaceDialogs>;
  data: Data | null;
  defaultClient?: Client;
  actions: WorkspaceActions;
  error: string;
  clearError: () => void;
}) {
  const { t, errorText } = useLanguage();
  const { modal, dismiss, issueTrigger, closeIssue } = dialogs;

  const alert = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (error && alert.current) revealField(alert.current);
  }, [error]);

  async function save(body: WorkspaceEdit) {
    // A failed refresh after a successful save belongs on the page. Only
    // an explicit cancel should clear an error as the dialog closes.
    if (await actions.mutate(body)) dismiss();
  }

  const form = { busy: actions.busy, onSave: save, onClose: close };
  const defaults = {
    defaultHourlyRateMinor: data?.defaultHourlyRateMinor ?? null,
    defaultCurrencyCode: data?.defaultCurrencyCode ?? "GBP",
  };

  function close() {
    if (actions.busy) return;
    dismiss();
    clearError();
  }

  return (
    <>
      {issueTrigger && <ReportIssueDialog onClose={closeIssue} />}
      {modal && (
        <Dialog
          wide={modal.kind === "client"}
          title={t(dialogTitle(modal))}
          onClose={close}
        >
          {error && (
            <div
              ref={alert}
              className="error-message"
              role="alert"
              tabIndex={-1}
            >
              {errorText(error)}
            </div>
          )}
          {modal.kind === "client" && (
            <ClientForm client={modal.item} {...defaults} {...form} />
          )}
          {modal.kind === "project" && (
            <ProjectForm
              project={modal.item}
              defaultClient={defaultClient}
              clients={data?.clients ?? []}
              {...defaults}
              {...form}
            />
          )}
          {modal.kind === "entry" && (
            <EntryForm
              entry={modal.item}
              projects={data?.projects ?? []}
              {...form}
            />
          )}
          {(modal.kind === "archive" || modal.kind === "delete") && (
            <ConfirmAction
              modal={modal}
              actions={actions}
              close={close}
              dismiss={dismiss}
            />
          )}
        </Dialog>
      )}
    </>
  );
}
