/**
 * @file Resolve bank drawer entry points and preview direct classifications.
 * These decisions use the draft snapshot. The ledger rechecks the final command.
 */

import { cashSale, matchesVatDate } from "./accounting/2026/sale-timing";
import { directPreview } from "./accounting";
import type { BankTransaction } from "./bank";
import {
  conversionLeg,
  personalLimit,
  sameClassification,
  type Classification,
  type Finance,
  type Ledger,
} from "./ledger";

/**
 * Initial task for a statement row. It lets callers open a particular match or review
 * directly instead of starting from the generic chooser.
 */
export type BankWorkflow =
  | {
      mode:
        | "choose"
        | "create"
        | "link"
        | "income"
        | "remove"
        | "clear"
        | "reclassify"
        | "batch";
    }
  | { mode: "sale" | "reverse"; paymentId?: string }
  | { mode: "invoice"; invoiceId?: string }
  | { mode: "direct"; kind?: Classification["kind"] }
  | { mode: "edit"; expenseId: string }
  | { mode: "unlink"; matchId: string };

export type BankMode =
  | "bills"
  | "choose"
  | "link"
  | "direct"
  | "income"
  | "external"
  | "invoice"
  | "remove"
  | "clear"
  | "reverse"
  | "unlink";

/**
 * A fresh batch row goes straight to the likely editor. Partly allocated rows
 * need the chooser first. A saved sale uses the chooser with a selected payment.
 */
export function initialBankTask(
  workflow: BankWorkflow,
  outgoing: boolean,
  used: number,
) {
  const initial =
    workflow.mode === "batch" && !used
      ? outgoing
        ? "create"
        : "invoice"
      : workflow.mode;
  const mode: BankMode =
    initial === "income" ||
    initial === "direct" ||
    initial === "link" ||
    initial === "remove" ||
    initial === "clear" ||
    initial === "invoice" ||
    initial === "reverse" ||
    initial === "unlink"
      ? initial
      : "choose";
  const selected =
    workflow.mode === "unlink"
      ? workflow.matchId
      : workflow.mode === "sale" || workflow.mode === "reverse"
        ? (workflow.paymentId ?? "")
        : "";
  return { initial, mode, selected };
}

/**
 * The initial task determines whether Back has a destination. Income opens
 * its own chooser, while reversing a saved sale returns to the payment.
 * Forms with their own preview actions must keep the generic footer hidden.
 */
export function bankNavigation(
  initial: BankWorkflow["mode"],
  mode: BankMode,
  {
    incomeFlow,
    split,
    hasInvoices,
    remaining,
  }: {
    incomeFlow: boolean;
    split: boolean;
    hasInvoices: boolean;
    remaining: number;
  },
) {
  const matching =
    mode === "invoice" ||
    mode === "external" ||
    mode === "reverse" ||
    mode === "bills";
  const review = mode === "choose" && hasInvoices;
  const sale = initial === "sale" || (review && !remaining);
  const backToIncome = incomeFlow && mode !== "income";
  const back =
    mode !== "choose" &&
    (backToIncome ||
      initial === "choose" ||
      initial === "batch" ||
      initial === "reclassify" ||
      (initial === "sale" && mode === "reverse"));
  const previewActions = mode === "direct" || review;

  function help() {
    if (mode === "link") return "expense";
    if (mode === "invoice" || sale || mode === "reverse") return "received";
    if (mode === "choose" && split) return "allocation";
    if (mode === "choose" || mode === "remove") return "transaction";
  }

  return {
    matching,
    sale,
    previewActions,
    back: back ? (backToIncome ? "income" : "choose") : undefined,
    help: help(),
  } as const;
}

/** A transfer can explain a second bank row for an existing conversion. */
export function relatedConversions(data: Finance, row: BankTransaction) {
  const ledger = data.ledger;
  const payments = new Map(
    ledger.payments.map((payment) => [payment.id, payment]),
  );
  const currencies = new Map(
    data.rows.map((transaction) => [transaction.id, transaction.currencyCode]),
  );
  const targets = new Map(
    ledger.matches.map((match) => [
      match.paymentId,
      currencies.get(match.bankId),
    ]),
  );
  return ledger.conversions.filter((conversion) =>
    conversionLeg(
      conversion,
      payments.get(conversion.paymentId)!,
      row,
      targets.get(conversion.paymentId)!,
    ),
  );
}

/**
 * Propose the original receipt or service date for automatic periods.
 * Suggesting a date alone must not trigger a discard prompt. Personal
 * shares can use only the amount left after existing payment links.
 */
export function classificationReview(
  row: BankTransaction,
  ledger: Ledger,
  initialEntry: Classification,
  draftEntry: Classification,
  {
    incomeDay,
    needsType,
    validAmount,
  }: {
    incomeDay: string;
    needsType: boolean;
    validAmount: boolean;
  },
) {
  const outgoing = row.amountMinor < 0;
  const showPeriod =
    !needsType &&
    !outgoing &&
    draftEntry.status === "REGULAR" &&
    ["standard", "reduced", "eu", "domestic", "export"].includes(
      draftEntry.kind,
    );
  const cash = showPeriod && cashSale(draftEntry.kind);
  const eu = showPeriod && draftEntry.kind === "eu";
  const entry = { ...draftEntry };
  // Switching away from Refund releases the link only on save. Switching
  // back before saving must restore the user's selection.
  if (entry.kind !== "refund") delete entry.refundInvoiceId;
  // Hidden source dates stay in the local draft only. A period chosen for
  // another treatment must never become a fabricated receipt or service.
  if (!cash || entry.receivedOn === row.date) delete entry.receivedOn;
  if (!eu) delete entry.serviceDate;
  if (cash) entry.vatDate = entry.receivedOn ?? row.date;
  else if (eu) entry.vatDate = entry.serviceDate ?? null;
  else if (showPeriod) entry.vatDate = incomeDay;
  const initial = cash || eu
    ? { ...initialEntry, vatDate: entry.vatDate }
    : showPeriod && !initialEntry.vatDate
      ? { ...initialEntry, vatDate: row.date }
      : initialEntry;
  const edited = !needsType && !sameClassification(entry, initial);
  const personal = entry.kind === "personal";
  const maximum = personalLimit(row, ledger.matches);
  const valid =
    !needsType &&
    validAmount &&
    entry.amount > 0 &&
    (!cash || !!entry.vatDate) &&
    (!personal || entry.amount <= maximum);
  const preview = valid ? directPreview(entry, row, entry.status) : null;
  // A historical period may need review even when no field has been edited.
  const preserved = initialEntry.confirmed && !edited && valid &&
    ((!cash && !eu) || (!!entry.vatDate && matchesVatDate(initialEntry, entry.vatDate)));
  return {
    entry,
    showPeriod,
    cash,
    eu,
    edited,
    personal,
    maximum,
    valid,
    preview,
    preserved,
  };
}
