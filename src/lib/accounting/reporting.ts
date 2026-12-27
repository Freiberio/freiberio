/**
 * @file Aggregate reviewed ledger facts into year-specific worksheet amounts and a
 * cross-year review queue. See tax-rules.ts for releases and docs/business-rules.md
 * for recognition examples.
 */

import type { Field } from "../accounting-2026";
import type { Message } from "../i18n";
import {
  bankBalances,
  feeStatementIndex,
  indexLedger,
  invoiceBalances,
  type Finance,
} from "../ledger";
import { reportingRules, reviewMatches } from "../tax-rules";
import { calculatorFor, calculatorForRevision } from "./calculators";

/**
 * Stable drill-down target for a worksheet contribution. A single bank row can fund
 * several reviewed allocations.
 */
export type TaxSource = { kind: "expense" | "bank"; id: string; label: string };

type Contribution = TaxSource & {
  date: string;
  amount: number;
  difference?: boolean;
};

/**
 * Match a date to a year and optionally a two-digit month or Q1–Q4. An empty period
 * includes the whole year.
 */
export function inVatPeriod(
  date: string,
  period: string,
  year: number = reportingRules.year,
) {
  if (date.slice(0, 4) !== String(year)) return false;
  const month = date.slice(5, 7);
  return (
    !period ||
    period === (period.startsWith("Q") ? "Q" + Math.ceil(+month / 3) : month)
  );
}

/**
 * One excluded source with blocking reasons and the years in which it may need
 * attention.
 */
export type TaxReview = TaxSource & {
  date: string;
  years: number[];
  reasons: Message[];
};

/**
 * Group postings by form and field, and reviews by source. Keep separate maps
 * for each summary call so annual and periodic views never share mutable totals.
 */
function reportGroups(year: number, period: string, hasWorksheet: boolean) {
  const fields = new Map<string, Field & { contributions: Contribution[] }>();
  const pending = new Map<string, TaxReview>();

  /**
   * Combine reasons for saved records across all affected tax years. The unallocated
   * part of a statement row belongs to Bank alone.
   */
  function review(
    source: TaxSource,
    reasons: Message[],
    date: string,
    dates: (string | null)[] = [],
  ) {
    const key = source.kind + source.id;
    const item: TaxReview = pending.get(key) ?? {
      ...source,
      date,
      reasons: [],
      years: [],
    };
    for (const reason of reasons)
      if (!item.reasons.includes(reason)) item.reasons.push(reason);
    for (const day of [date, ...dates]) {
      if (!day) continue;
      const year = Number(day.slice(0, 4));
      if (!item.years.includes(year)) item.years.push(year);
    }
    pending.set(key, item);
  }

  /**
   * Keep each source contribution for drill-down even after summing amounts for a
   * form. Only the periodic VAT worksheet uses the requested month or quarter.
   */
  function include(entries: Field[], source: TaxSource) {
    if (!hasWorksheet) return;
    for (const entry of entries) {
      // The calculator has already assigned EÜR rent to its recognition
      // year, which may differ from the actual bank date on the contribution.
      if (
        entry.form !== "EÜR" &&
        !inVatPeriod(entry.date, entry.form === "UStVA" ? period : "", year)
      )
        continue;
      // Field numbers are local to each form. A single bank row can also
      // contribute several times, for example once per invoice line.
      const fieldKey = entry.form + entry.field;
      const field = fields.get(fieldKey) ?? {
        ...entry,
        amount: 0,
        contributions: [],
      };
      field.amount += entry.amount;
      field.contributions.push({
        ...source,
        date: entry.date,
        amount: entry.amount,
        difference: entry.difference,
      });
      fields.set(fieldKey, field);
    }
  }

  return { fields, pending, review, include };
}

/**
 * Group confirmed contributions by form and field for one tax year.
 * The period (e.g. "02" or "Q1") narrows UStVA alone. The pending and
 * unclassified lists span years so the review screen can also show records
 * for which no worksheet exists.
 */
export function summary(
  data: Finance,
  period: string,
  year: number = reportingRules.year,
) {
  const worksheet = calculatorFor(year);
  // The cross-year review queue still needs eligibility checks when no
  // worksheet exists. Only the requested worksheet can receive amounts.
  const checks = worksheet ?? calculatorForRevision(reportingRules.id)!;
  const {
    expensePreview,
    directPreview,
    invoicePreview,
    currentConfirmation,
    conversionFees,
  } = checks;
  const { fields, pending, review, include } = reportGroups(year, period, !!worksheet);
  const rentYears = new Set<number>();

  const ledger = data.ledger;
  const index = indexLedger(ledger);
  const fees = conversionFees(data);
  const statementFor = feeStatementIndex(data);
  for (const expense of ledger.expenses) {
    const expenseDraft = index.draft(expense);
    const preview = expensePreview(
      expenseDraft,
      fees.get(expense.id),
      statementFor(expenseDraft),
    );
    for (const year of preview.rentYears) rentYears.add(year);
    const source = {
      kind: "expense",
      id: expense.id,
      label: [expense.supplier, expense.reference].filter(Boolean).join(" · "),
    } as const;
    if (currentConfirmation(expenseDraft) && !preview.reasons.length)
      include(preview.entries, source);
    else
      review(
        source,
        preview.reasons.length
          ? preview.reasons
          : [
              expense.confirmed
                ? "Calculation rules changed. Review and confirm again."
                : "Awaiting confirmation",
            ],
        expense.date,
        [
          ...preview.vatDates,
          ...expenseDraft.payments.map((payment) => payment.date),
          ...expenseDraft.assets.map((asset) => asset.date),
          ...preview.rentYears.map(String),
        ],
      );
  }

  const rows = new Map(data.rows.map((row) => [row.id, row]));
  const used = bankBalances(ledger);
  // A split row can appear here for its unallocated remainder and in
  // pending for a saved share. Counting either list alone loses work.
  const toClassify = data.rows.filter(
    (row) => (used.get(row.id) ?? 0) < Math.abs(row.amountMinor),
  );
  for (const classification of ledger.classifications) {
    const row = rows.get(classification.bankId)!;
    const preview = directPreview(classification, row, classification.status);
    const source = {
      kind: "bank",
      id: row.id,
      label: row.description,
    } as const;
    if (
      preview.reason ||
      !classification.confirmed ||
      !reviewMatches(classification, row.date)
    )
      review(
        source,
        [
          preview.reason ?? (classification.confirmed
            ? "Calculation rules changed. Review and confirm again."
            : "Awaiting confirmation"),
        ],
        row.date,
        [classification.vatDate, classification.receivedOn ?? null, classification.serviceDate ?? null],
      );
    else include(preview.entries, source);
  }

  const balances = invoiceBalances(ledger);
  const invoices = new Map(
    data.invoices.map((invoice) => [invoice.id, invoice]),
  );
  const conversions = new Map(
    ledger.conversions.map((conversion) => [conversion.paymentId, conversion]),
  );
  const payments = new Map(
    ledger.payments.map((payment) => [payment.id, payment]),
  );
  // validateLedger guarantees one conversion and one statement link per
  // sale payment. Iterate allocations because a single credit can settle
  // several invoices with different tax treatments.
  for (const allocation of ledger.allocations.filter(
    (candidate) => candidate.kind === "invoice",
  )) {
    const invoice = invoices.get(allocation.target)!;
    const conversion = conversions.get(allocation.paymentId)!;
    const payment = payments.get(allocation.paymentId)!;
    const id = index.links.get(payment.id)![0].bankId;
    const source = {
      kind: "bank",
      id,
      label: invoice.number + " · " + invoice.client,
    } as const;
    const result = invoicePreview(
      invoice,
      payment,
      conversion,
      rows.get(id)!.currencyCode,
      balances.before(payment.id),
    );
    if (conversion.confirmed && reviewMatches(conversion, payment.date) && !result.reason)
      include(result.entries, source);
    else
      review(
        source,
        [
          result.reason ?? (conversion.confirmed
            ? "Calculation rules changed. Review and confirm again."
            : "Review the sale, tax period and valuations separately."),
        ],
        payment.date,
        [
          invoice.date,
          invoice.serviceDate,
          conversion.date,
          conversion.vatDate,
          rows.get(id)!.date,
        ],
      );
  }

  return {
    fields: [...fields.values()].sort((a, ledger) => a.line - ledger.line),
    toClassify,
    pending: [...pending.values()],
    rentYears: [...rentYears],
  };
}
