/**
 * @file Guard edits from open forms against the snapshot selected by the
 * vault queue. A background read can advance the encrypted revision while
 * the form still shows older values. See docs/architecture.md.
 */

import { profileSectionSchema } from "../billing-validation";
import type { CurrencyCode } from "../billing";
import { sectionValues, toDraft } from "../profile-draft";
import { profileOn } from "../profile-history";
import type { WorkspaceBackup } from "../workspace-backup";
import { staleProfileMessage, staleRecordMessage } from "./format";
import { invalid } from "./workspace";

/**
 * Compare saved fields by name. View-only counts and expanded relations
 * never participate. Compare nested settings independently of property order.
 */
function matches(original: unknown, current: Record<string, unknown>): boolean {
  if (!original || typeof original !== "object" || Array.isArray(original))
    return false;
  const opened = original as Record<string, unknown>;
  return Object.entries(current).every(([field, value]) =>
    value && typeof value === "object"
      ? matches(opened[field], value as Record<string, unknown>)
      : opened[field] === value,
  );
}

/**
 * Check the selected section as of the date the user is editing. Changes in
 * other sections and later scheduled versions remain independent.
 */
function checkProfile(data: WorkspaceBackup, input: Record<string, unknown>) {
  const section = profileSectionSchema.parse(input.section);
  const date =
    typeof input.effectiveFrom === "string" ? input.effectiveFrom : undefined;
  const profile = data.businessProfile;
  // A full-year change can span several snapshots with the same frequency.
  // Checking only today's fields would miss an intervening backdated edit.
  if (input.annualFrequency) {
    const saved = profile?.history?.tax ?? [];
    const opened = input.originalTaxHistory ?? [];
    if (!Array.isArray(opened) || saved.length !== opened.length ||
        saved.some((version, index) => !matches(opened[index], version)))
      invalid(staleProfileMessage, 409);
  }
  const draft = toDraft(
    profile && {
      ...profileOn(profile, date),
      currencyCode: profile.currencyCode as CurrencyCode,
    },
  );
  if (!matches(input.original, sectionValues(draft, section)))
    invalid(staleProfileMessage, 409);
}

/**
 * Run after any preceding refresh and before building the candidate save.
 * Missing targets and linked invoice lines have their own domain errors.
 * @throws DataError with status 409 if the open form lost its baseline.
 */
export function checkForm(
  data: WorkspaceBackup,
  path: string,
  input: Record<string, unknown>,
) {
  if (path === "/api/business-profile") return checkProfile(data, input);
  if (path !== "/api/workspace") return;
  const { action, id, original } = input;
  if (action === "save-client" || action === "save-project") {
    if (!id) return;
    const rows = action === "save-client" ? data.clients : data.projects;
    const row = rows.find((item) => item.id === id);
    if (!row) return;
    const { createdAt, ...fields } = row;
    if (!matches(original, fields)) invalid(staleRecordMessage, 409);
  }
  if (
    action === "edit-entry" ||
    action === "delete-entry" ||
    action === "set-start"
  ) {
    const entry = data.entries.find((item) => item.id === id);
    if (!entry || entry.invoiceLineId) return;
    if (action === "set-start") {
      if (!entry.endedAt && input.originalStart !== entry.startedAt)
        invalid(staleRecordMessage, 409);
      return;
    }
    const { createdAt, updatedAt, invoiceLineId, ...fields } = entry;
    if (!matches(original, fields)) invalid(staleRecordMessage, 409);
  }
}
