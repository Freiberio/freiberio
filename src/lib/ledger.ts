/**
 * @file Shared ledger record shapes and read models for Bank, Expenses and Taxes.
 * Allocations assign payments to bills or invoices. Matches connect payments to
 * statement rows. See docs/architecture.md and ledger-validation.ts.
 */

import { importReceiptSchema } from "./import-history";
import { importProfileSchema } from "./import-profiles";
import { adjustmentSchema } from "./invoice-adjustment";
import { z } from "zod";
import { externalInvoiceSchema, type ExternalInvoice } from "./external-invoice";
import { maxBankAmount, type BankTransaction } from "./bank";
import {
  currencyCodes,
  vatStatusOptions,
  type CurrencyCode,
  type VatFrequency,
} from "./billing";
import { categoryIds } from "./expense-categories";
import { outsideEuExport } from "./vat";
import { bankRateMethod, convert, rateSchema, valuationSchema } from "./exchange";
import type { Message } from "./i18n";

const id = z.uuid(),
  date = z.iso.date(),
  currency = z.enum(currencyCodes);
const text = z.string().trim().max(250);
const money = z.int().nonnegative().max(maxBankAmount),
  positive = money.positive();
const percent = z.int().min(0).max(10000);
export const purchaseVat = {
  pending: "Check VAT treatment",
  standard: "19% German VAT",
  reduced: "7% German VAT",
  exempt: "Exempt or non-taxable purchase",
  small: "Small business supplier",
  private: "Private supplier",
  eu: "EU service · reverse charge",
  outside: "Non-EU service · reverse charge",
  domestic: "Domestic reverse charge · § 13b",
  import: "Import of goods or other special case",
  foreign: "Foreign VAT",
} as const satisfies Record<string, Message>;
export const directTypes = {
  personal: "Personal",
  transfer: "Transfer between business accounts",
  tax: "VAT advance payment or refund",
  personalTax: "Personal tax paid from the business account",
  refund: "Refund",
  other: "Other",
  standard: "Domestic sales · 19%",
  reduced: "Domestic sales · 7%",
  eu: "EU B2B services · § 18b",
  domestic: "German sales · customer owes VAT",
  export: outsideEuExport.label,
  small: "Domestic small business sale",
} as const satisfies Record<string, Message>;

export const values = <T extends object>(o: T) =>
  Object.keys(o) as (keyof T & string)[];

export const itemSchema = z.strictObject({
  id,
  category: z.enum(categoryIds),
  rentPeriod: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  rentDueDate: date.optional(),
  amount: positive,
  inclusive: z.boolean(),
  vat: z.enum(values(purchaseVat)),
  foreignRate: percent,
  business: percent,
  deduction: percent,
  input: percent,
}).refine((item) => item.category !== "homeRent" || item.vat === "exempt", {
  path: ["vat"],
  message: "No VAT charged",
});

/**
 * One purchase line. inclusive determines whether amount includes VAT. Business use
 * and input entitlement are separate shares in basis points.
 */
export type Item = z.infer<typeof itemSchema>;

export const assetSchema = z.strictObject({
  id,
  itemId: id,
  name: text,
  date,
  method: z.enum(["review", "gwg", "linear", "it"]),
  years: z.int().min(1).max(100),
  basis: text.optional(),
  standalone: z.boolean(),
});

/**
 * Acquisition details for one expense item. The applicable calculator derives the
 * schedule from these values and the item's cost.
 */
export type Asset = z.infer<typeof assetSchema>;

export const expenseSchema = z.strictObject({
  id,
  supplier: text.min(1),
  date,
  currency,
  total: positive,
  status: z.enum(vatStatusOptions.map((v) => v.value)),
  reference: text,
  external: z.boolean(),
  feeStatementKept: z.literal(true).optional(),
  oneOffConversionFee: z.literal(true).optional(),
  documents: z.array(id).max(100),
  notes: z.string().max(5000),
  items: z.array(itemSchema).min(1).max(500),
  vatDate: date.nullable(),
  serviceDate: date.nullable(),
  received: date.nullable(),
  invoiceChecked: z.boolean(),
  valuations: z.array(valuationSchema).max(4),
  confirmed: z.boolean(),
  rule: z.string().max(50).nullable(),
});

/**
 * Supplier bill and evidence references. Payments and assets live in separate ledger
 * collections and are joined by indexLedger.
 */
export type Expense = z.infer<typeof expenseSchema>;

export const methods = {
  bank: "Bank",
  cash: "Cash",
  other: "Other",
  conversion: "Settled through conversion",
} as const;
export const paymentSchema = z.strictObject({
  id,
  date,
  amount: positive,
  currency,
  method: z.enum(values(methods)),
});

/**
 * Cash event in the target’s currency. Its date may differ from both the statement
 * booking and the VAT period.
 */
export type Payment = z.infer<typeof paymentSchema>;

const allocationSchema = z.strictObject({
  id,
  paymentId: id,
  kind: z.enum(["expense", "invoice"]),
  target: z.string().min(1).max(100),
  amount: positive,
});
export const matchSchema = z.strictObject({
  id,
  created: z.enum(["expense", "payment"]).optional(),
  paymentId: id,
  bankId: id,
  amount: positive,
  bankAmount: positive,
  rate: rateSchema,
});

/**
 * The payment-side amount and bank-side consumption can use different currencies.
 * Optional origin metadata limits what Undo match may remove.
 */
export type BankMatch = z.infer<typeof matchSchema>;

export const conversionSchema = z.strictObject({
  external: externalInvoiceSchema.optional(),
  id,
  paymentId: id,
  feeExpense: id.nullable(),
  fxReviewed: z.boolean().optional(),
  vatDate: date.nullable().default(null),
  confirmed: z.boolean().default(false),
  rule: expenseSchema.shape.rule.optional(),
  // null means the fee still needs checking. Zero confirms no separate charge.
  fee: money.nullable(),
  oneOff: z.literal(true).optional(),
  feeCurrency: currency,
  date,
  rate: rateSchema,
  rateMethod: bankRateMethod.optional(),
  source: text.min(1),
  valuations: z.array(valuationSchema).max(2),
});

/**
 * One invoice payment’s settlement and review record, including plain EUR shares. A
 * null fee means unresolved. Zero explicitly records no fee.
 */
export type Conversion = z.infer<typeof conversionSchema>;

export const classificationSchema = z.strictObject({
  id,
  bankId: id,
  conversionId: id.optional(),
  // Only an explicit link can reduce a cancelled invoice's customer credit.
  // Older refund classifications have no target and remain unassigned.
  refundInvoiceId: allocationSchema.shape.target.optional(),
  status: expenseSchema.shape.status,
  amount: positive,
  kind: z.enum(values(directTypes)),
  // Direct income has no separate payment or invoice. Preserve an earlier
  // receipt or EU service date independently of the imported bank facts.
  receivedOn: date.optional(),
  serviceDate: date.optional(),
  reference: text,
  vatDate: date.nullable(),
  vatMinor: money.nullable(),
  confirmed: z.boolean(),
  rule: expenseSchema.shape.rule.optional(),
});

/**
 * Direct treatment of money on a statement row. A personal share can coexist with
 * matches against the rest of the row.
 */
export type Classification = z.infer<typeof classificationSchema>;

/**
 * Confirmation belongs to these facts. Presentation and the confirmation flag itself
 * do not turn an unchanged classification into a new one.
 */
export function sameClassification(a: Classification, b: Classification) {
  return (
    a.bankId === b.bankId &&
    a.amount === b.amount &&
    a.kind === b.kind &&
    a.status === b.status &&
    a.reference === b.reference &&
    a.receivedOn === b.receivedOn &&
    a.serviceDate === b.serviceDate &&
    a.vatDate === b.vatDate &&
    a.vatMinor === b.vatMinor &&
    a.conversionId === b.conversionId &&
    a.refundInvoiceId === b.refundInvoiceId
  );
}

/**
 * Use bank-side amounts even when the bill is denominated in another currency. The
 * existing personal allocation is being replaced, so only matches count.
 */
export function personalLimit(row: BankTransaction, matches: BankMatch[]) {
  return matches.reduce(
    (left, match) => (match.bankId === row.id ? left - match.bankAmount : left),
    Math.abs(row.amountMinor),
  );
}

export const undoConflict =
  "Undo is unavailable because the workspace changed. Your newer changes are safe." satisfies Message;

/**
 * A reference to a single in-memory inverse. Restoring an identical ledger from JSON
 * cannot recreate the association.
 */
export type BankUndo = {
  action: "undo";
  token: string;
  revision: number;
};

/**
 * UI effects of one successful command. continueBank selects work to resume and
 * releasedBank identifies newly available money. The writer attaches the revision.
 */
export type BankSaveResult = {
  continueBank?: string;
  releasedBank?: string;
  undone?: boolean;
  revision?: number;
  undo?: BankUndo;
  notice?: Message;
  ok?: boolean;
  imported?: number;
  skipped?: number;
  disputed?: number;
};

export const documentSchema = z.strictObject({
  id,
  objectId: id,
  filename: text.min(1),
  type: z.enum(["pdf", "png", "jpg", "xml"]),
  size: z
    .int()
    .positive()
    .max(10 * 1024 * 1024),
  digest: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  salt: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  iv: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
});

/**
 * Private metadata for one original. Bills reference id, while objectId locates
 * ciphertext and may change on restore.
 */
export type Receipt = z.infer<typeof documentSchema>;

const historySchema = z.strictObject({
  revision: z.int().nonnegative().optional(),
  at: z.iso.datetime(),
  action: z.string().max(50),
  record: z.string().max(100),
  before: z.string().max(2000000),
});

const list = <T extends z.ZodType>(schema: T) => z.array(schema).max(100000);

export const ledgerSchema = z.strictObject({
  cashVatAcknowledged: z.literal(true).optional(),
  adjustments: list(adjustmentSchema).optional(),
  imports: list(importReceiptSchema).optional(),
  profiles: list(importProfileSchema).optional(),
  revision: z.int().nonnegative(),
  expenses: list(expenseSchema),
  assets: list(assetSchema),
  payments: list(paymentSchema),
  allocations: list(allocationSchema),
  matches: list(matchSchema),
  conversions: list(conversionSchema),
  classifications: list(classificationSchema),
  documents: list(documentSchema),
  history: list(historySchema),
});

/**
 * Normalized financial records inside a workspace backup. This revision counts ledger
 * changes independently of encrypted envelope saves.
 */
export type Ledger = z.infer<typeof ledgerSchema>;

/** Return fresh collections for a workspace that has never saved a bank command. */
export const emptyLedger = (): Ledger => ({
  revision: 0,
  expenses: [],
  assets: [],
  payments: [],
  allocations: [],
  matches: [],
  conversions: [],
  classifications: [],
  documents: [],
  history: [],
});

/**
 * Cumulative rounding follows receipt dates. Preserve same-day order and the slots of
 * unrelated allocations. Only an edit or a match opts into reordering, so reading an
 * existing workspace never changes its confirmed postings.
 * @param edit - Optional proposed date to preview without changing the saved payment.
 */
export function orderInstalments(
  ledger: Ledger,
  targets: Set<string>,
  edit?: Pick<Payment, "id" | "date">,
) {
  const slotsByInvoice = new Map<string, number[]>();
  ledger.allocations.forEach((allocation, index) => {
    if (allocation.kind !== "invoice" || !targets.has(allocation.target))
      return;
    const slots = slotsByInvoice.get(allocation.target) ?? [];
    slots.push(index);
    slotsByInvoice.set(allocation.target, slots);
  });
  if (![...slotsByInvoice.values()].some((slots) => slots.length > 1))
    return ledger;
  const paymentDates = new Map(
    ledger.payments.map((payment) => [payment.id, payment.date]),
  );
  if (edit) paymentDates.set(edit.id, edit.date);
  const allocations = ledger.allocations.slice();
  for (const slots of slotsByInvoice.values()) {
    const ordered = slots
      .map((slot) => allocations[slot])
      .sort((a, b) =>
        paymentDates
          .get(a.paymentId)!
          .localeCompare(paymentDates.get(b.paymentId)!),
      );
    slots.forEach((slot, position) => {
      allocations[slot] = ordered[position];
    });
  }
  return { ...ledger, allocations };
}

/**
 * One payment per allocation keeps dates, tax review and unlinking independent. A
 * statement credit may fund several of these payments.
 * Build one balance lookup for the current allocation order. `before(paymentId)`
 * returns the minor units already paid on the invoice, which fixes the rounding
 * basis. A cancelled receivable can still hold a customer credit.
 */
export function invoiceBalances(ledger: Ledger | undefined) {
  const reversals = new Set(
    ledger?.adjustments
      ?.filter((adjustment) => adjustment.kind !== "details")
      .map((adjustment) => adjustment.originalId),
  );
  const refunded = new Map<string, number>();
  for (const { refundInvoiceId, amount } of ledger?.classifications ?? []) {
    if (refundInvoiceId)
      refunded.set(refundInvoiceId, (refunded.get(refundInvoiceId) ?? 0) + amount);
  }
  const totals = new Map<string, number>(),
    offsets = new Map<string, number>();
  // invoicePreview needs the amount already paid immediately before each
  // instalment to reproduce its share of the frozen line totals and VAT.
  for (const allocation of ledger?.allocations ?? []) {
    if (allocation.kind !== "invoice") continue;
    const amountPreviouslyPaid = totals.get(allocation.target) ?? 0;
    offsets.set(allocation.paymentId, amountPreviouslyPaid);
    totals.set(allocation.target, amountPreviouslyPaid + allocation.amount);
  }
  return {
    before: (paymentId: string) => offsets.get(paymentId) ?? 0,
    balance: (invoiceId: string, total: number) => {
      const received = totals.get(invoiceId) ?? 0;
      const cancelled = reversals.has(invoiceId);
      // Refunds settle the credit only. Preserve the gross receipts and
      // cumulative offsets used to reproduce the original tax contributions.
      const outstanding = cancelled ? 0 : total - received;
      return {
        received,
        outstanding,
        cancelled,
        credit: cancelled ? received - (refunded.get(invoiceId) ?? 0) : 0,
        paid: !cancelled && outstanding === 0,
      };
    },
  };
}

/**
 * Common read model reconstructed from an issued snapshot or the external invoice
 * facts on a conversion. See finance in ledger-validation.ts.
 */
export type SalesInvoice = {
  external?: ExternalInvoice;
  due?: string;
  id: string;
  number: string;
  client: string;
  country: string;
  currency: CurrencyCode;
  total: number;
  date: string;
  status: Expense["status"];
  serviceDate: string;
  lines: { net: number; vat: number; reason: string | null; rate: number }[];
};

/**
 * Statement rows, invoices and tax settings projected over a ledger. Treat references
 * as belonging to the source snapshot.
 */
export type Finance = {
  taxHistory?: import("./profile-history").TaxTimeline;
  clients?: Pick<import("./types").Client, "id" | "name" | "billingName" | "archived">[];
  accounts?: import("./bank").BankAccount[];
  ledger: Ledger;
  vatFrequency: VatFrequency;
  rows: BankTransaction[];
  invoices: SalesInvoice[];
  status: Expense["status"];
};

/**
 * Editor view of a payment with all its bank links attached, including partial
 * matches.
 */
export type ExpensePayment = Payment & { links: BankMatch[] };

/**
 * A complete expense edit assembled from several ledger collections. Clone before
 * editing because some records may still be shared.
 */
export type ExpenseDraft = {
  expense: Expense;
  assets: Asset[];
  payments: ExpensePayment[];
};

/**
 * Build a temporary comparison key for a draft or the fields selected by
 * taxFacts. Parsing an unfinished draft would trim text or reject partial
 * input. Sort only object keys here. Line order breaks rounding ties.
 */
export function expenseComparisonKey(records: {
  expense: Partial<Expense>;
  assets: Asset[];
  payments: Payment[];
}) {
  return JSON.stringify(records, (_key, value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((field) => [field, value[field]]),
    );
  });
}

/**
 * Compare the facts that determine amounts and timing in both the editor and writer.
 * Evidence and bank links can change independently, so callers still have to check
 * eligibility before preserving a confirmed review. JSON omits undefined
 * options and retains explicit nulls. See docs/architecture.md#comparing-saved-records.
 */
export function taxFacts(expenseDraft: ExpenseDraft) {
  const {
    notes,
    documents,
    external,
    feeStatementKept,
    confirmed,
    rule,
    ...facts
  } = expenseDraft.expense;
  return expenseComparisonKey({
    expense: facts,
    assets: expenseDraft.assets,
    payments: expenseDraft.payments.map(({ links, ...payment }) => payment),
  });
}

/**
 * Index a single ledger snapshot by payment and item IDs. Reuse for batches of
 * drafts. Rebuild after a mutation unless the operation explicitly needs the prior
 * links.
 */
export function indexLedger(ledger: Ledger) {
  const links = new Map<string, BankMatch[]>();
  for (const match of ledger.matches) {
    const list = links.get(match.paymentId) ?? [];
    list.push(match);
    links.set(match.paymentId, list);
  }
  const targets = new Map(
    ledger.allocations.map((allocation) => [allocation.paymentId, allocation]),
  );
  const payments = new Map<string, ExpensePayment[]>();
  for (const payment of ledger.payments) {
    const allocation = targets.get(payment.id);
    if (allocation?.kind !== "expense") continue;
    const list = payments.get(allocation.target) ?? [];
    list.push({ ...payment, links: links.get(payment.id) ?? [] });
    payments.set(allocation.target, list);
  }
  const assets = new Map(ledger.assets.map((asset) => [asset.itemId, asset]));
  function draft(expense: Expense): ExpenseDraft {
    return {
      expense,
      assets: expense.items.flatMap((item) => assets.get(item.id) ?? []),
      payments: payments.get(expense.id) ?? [],
    };
  }
  return { draft, links, targets };
}

/**
 * Assemble one bill with its assets and linked payments. Use indexLedger once for a
 * list of bills.
 */
export function draftOf(ledger: Ledger, expense: Expense) {
  return indexLedger(ledger).draft(expense);
}

/**
 * Determine what an individual match may undo from its recorded origin, coverage and
 * surviving dependencies. Old matches without an origin keep the payment.
 */
export function expenseMatchUndo(
  expenseDraft: ExpenseDraft,
  payment: ExpensePayment,
  match: BankMatch,
) {
  const removePayment =
    !!match.created &&
    payment.links.length === 1 &&
    match.amount === payment.amount;
  const deleteExpense =
    removePayment &&
    match.created === "expense" &&
    expenseDraft.payments.length === 1;
  return { removePayment, deleteExpense };
}

export function feeCategory(category: Item["category"]) {
  return category === "bank" || category === "conversion";
}

/**
 * Require every line to be a fee recorded without VAT before accepting the special
 * statement evidence route.
 */
export function exemptFee(expense: Expense) {
  return (
    expense.items.length > 0 &&
    expense.items.every(
      (item) => feeCategory(item.category) && item.vat === "exempt",
    )
  );
}

/**
 * Rebuild proof from the current statement links. A payment with its fee deducted
 * only proves the net credit unless the statement identifies the fee.
 * @returns A lookup that can check proposed links on a draft against this snapshot.
 */
export function feeStatementIndex({ ledger, rows }: Finance) {
  const bank = new Map(rows.map((row) => [row.id, row]));
  const credits = new Map(
    ledger.matches.map((match) => [match.paymentId, bank.get(match.bankId)]),
  );
  const conversions = new Map(
    ledger.conversions.map((conversion) => [conversion.id, conversion]),
  );
  const charges = new Map<string, BankTransaction>();
  for (const conversion of ledger.conversions) {
    if (!conversion.feeExpense || !conversion.fee) continue;
    const credit = credits.get(conversion.paymentId);
    if (
      credit?.fee?.amount === conversion.fee &&
      credit.fee.currency === conversion.feeCurrency
    )
      charges.set(conversion.feeExpense, credit);
  }
  // An explicitly linked fee debit on the source account is also evidence.
  const payments = new Map(
    ledger.payments.map((payment) => [payment.id, payment]),
  );
  for (const entry of ledger.classifications) {
    if (!entry.conversionId) continue;
    const conversion = conversions.get(entry.conversionId);
    if (!conversion?.feeExpense) continue;
    const payment = payments.get(conversion.paymentId);
    const credit = credits.get(conversion.paymentId);
    const row = bank.get(entry.bankId);
    if (
      row &&
      credit &&
      payment &&
      conversionLeg(conversion, payment, row, credit.currencyCode) === "fee"
    )
      charges.set(conversion.feeExpense, row);
  }
  return ({ expense, payments }: ExpenseDraft): BankTransaction | undefined => {
    if (!exemptFee(expense) || payments.length !== 1) return;
    const [payment] = payments;
    if (
      payment.amount !== expense.total ||
      payment.currency !== expense.currency
    )
      return;
    if (payment.method === "conversion") return charges.get(expense.id);
    // A standalone fee must account for the entire debit, not just a
    // manually allocated share of a larger purchase.
    if (payment.method !== "bank" || payment.links.length !== 1) return;
    const [link] = payment.links;
    const row = bank.get(link.bankId);
    if (
      row &&
      row.currencyCode === expense.currency &&
      row.amountMinor === -expense.total &&
      link.amount === expense.total &&
      link.bankAmount === expense.total
    )
      return row;
  };
}

/**
 * Apply the app’s rent and fee exceptions to the evidence check. Legal sufficiency of
 * the records remains a separate review.
 */
export function receiptOptional(expense: Expense, statement?: BankTransaction) {
  return (
    (expense.items.length > 0 &&
      expense.items.every((item) => item.category === "homeRent")) ||
    (exemptFee(expense) && (!!statement || !!expense.feeStatementKept))
  );
}

/**
 * Choose the evidence label and missing-proof status used by the editor and tax
 * preview. Supply the verified statement when one qualifies.
 */
export function evidence(expense: Expense, statement?: BankTransaction) {
  if (expense.documents.length) return "Receipt uploaded" as const;
  if (expense.external && expense.reference.trim())
    return "Evidence stored externally" as const;
  if (exemptFee(expense)) {
    if (statement) return "Linked bank statement" as const;
    if (expense.feeStatementKept)
      return "Fee statement kept separately" as const;
  }
  return receiptOptional(expense)
    ? ("Receipt optional" as const)
    : ("Missing evidence" as const);
}

/**
 * Compute bill settlement and bank matching independently in bill minor units. A paid
 * bill can still have an open bank match.
 */
export function progress(payments: ExpensePayment[], total: number) {
  const paid = payments.reduce((sum, payment) => sum + payment.amount, 0);
  // "open" is the paid amount still awaiting a statement match, in bill
  // currency. "remaining" below is the amount still owed to the supplier.
  const open = payments.reduce(
    (sum, payment) =>
      payment.method === "bank"
        ? sum +
          payment.amount -
          payment.links.reduce(
            (linkedAmount, match) => linkedAmount + match.amount,
            0,
          )
        : sum,
    0,
  );
  const status =
    paid === 0 ? "Unpaid" : paid === total ? "Paid" : "Partially paid";
  const matching =
    !paid || open === paid
      ? "Unmatched"
      : open
        ? "Partially matched"
        : "Fully matched";
  return { paid, open, remaining: total - paid, status, matching } as const;
}

/**
 * Return the positive amount already consumed on each statement row. A foreign
 * payment's amount is in the wrong currency for this limit.
 */
export function bankBalances(ledger: Ledger) {
  const used = new Map<string, number>();
  for (const match of ledger.matches)
    used.set(match.bankId, (used.get(match.bankId) ?? 0) + match.bankAmount);
  for (const classification of ledger.classifications)
    used.set(
      classification.bankId,
      (used.get(classification.bankId) ?? 0) + classification.amount,
    );
  return used;
}

export type AllocationIssue =
  | { kind: "limit"; maximum: number; excess: number; currency: CurrencyCode }
  | { kind: "positive" | "link" | "rate" }
  | { kind: "conversion"; expected: number; currency: CurrencyCode };

/**
 * Replace only this expense's saved links with its draft. A row's maximum leaves room
 * for every other allocation, including a personal remainder.
 * @returns Per-payment and per-link issues and available amounts for the editor.
 * Final persistence checks run independently in validateLedger.
 */
export function expenseAllocations(
  data: Finance,
  { expense, payments }: ExpenseDraft,
) {
  const used = bankBalances(data.ledger);
  const savedPayments = draftOf(data.ledger, expense).payments;
  const sharedPayments = new Set(
    savedPayments
      .filter((payment) => payment.links.length > 1)
      .map((payment) => payment.id),
  );
  for (const payment of savedPayments)
    for (const link of payment.links)
      used.set(link.bankId, (used.get(link.bankId) ?? 0) - link.bankAmount);
  const allocated = new Map<string, number>();
  for (const payment of payments)
    for (const link of payment.links) {
      used.set(link.bankId, (used.get(link.bankId) ?? 0) + link.bankAmount);
      allocated.set(
        link.bankId,
        (allocated.get(link.bankId) ?? 0) + link.bankAmount,
      );
    }
  const balance = (row: BankTransaction) =>
    -row.amountMinor - (used.get(row.id) ?? 0);
  const rows = new Map(data.rows.map((row) => [row.id, row]));
  const paymentIssues = new Map<string, AllocationIssue>();
  const linkIssues = new Map<string, AllocationIssue>();
  const state = progress(payments, expense.total);
  function limit(
    amount: number,
    remaining: number,
    currency: CurrencyCode,
  ): AllocationIssue | undefined {
    if (amount <= 0) return { kind: "positive" };
    if (remaining >= 0) return;
    const maximum = Math.max(0, amount + remaining);
    return { kind: "limit", maximum, excess: amount - maximum, currency };
  }
  for (const payment of payments) {
    const paymentIssue = limit(
      payment.amount,
      state.remaining,
      payment.currency,
    );
    if (paymentIssue) paymentIssues.set(payment.id, paymentIssue);
    const paymentRemaining =
      payment.amount -
      payment.links.reduce((sum, link) => sum + link.amount, 0);
    const seen = new Set<string>();
    for (const link of payment.links) {
      const row = rows.get(link.bankId);
      if (
        !row ||
        row.amountMinor >= 0 ||
        payment.method !== "bank" ||
        seen.has(link.bankId)
      ) {
        linkIssues.set(link.id, { kind: "link" });
        continue;
      }
      seen.add(link.bankId);
      const sameCurrency = payment.currency === row.currencyCode;
      const issue =
        limit(
          link.amount,
          sameCurrency
            ? Math.min(paymentRemaining, balance(row))
            : paymentRemaining,
          payment.currency,
        ) ?? limit(link.bankAmount, balance(row), row.currencyCode);
      if (issue) linkIssues.set(link.id, issue);
      else if (sameCurrency) {
        if (link.amount !== link.bankAmount || link.rate !== "1")
          linkIssues.set(link.id, { kind: "link" });
      } else {
        try {
          const expected = convert(
            link.amount,
            payment.currency,
            row.currencyCode,
            link.rate,
          );
          if (!expected) linkIssues.set(link.id, { kind: "rate" });
          else if (expected !== link.bankAmount)
            linkIssues.set(link.id, {
              kind: "conversion",
              expected,
              currency: row.currencyCode,
            });
        } catch {
          linkIssues.set(link.id, { kind: "rate" });
        }
      }
    }
  }
  return {
    state,
    rows,
    allocated,
    balance,
    paymentIssues,
    linkIssues,
    sharedPayments,
    invalid: !!(paymentIssues.size || linkIssues.size),
  };
}

/**
 * Some providers export the original gross, others the amount exchanged after
 * deducting a source-currency fee. Neither permits a conflicting fee.
 */
export function matchesStatement(
  row: BankTransaction,
  invoice: Pick<SalesInvoice, "total" | "currency">,
  fee: number,
  feeCurrency: CurrencyCode,
) {
  if (
    row.fee?.amount &&
    (fee !== row.fee.amount || feeCurrency !== row.fee.currency)
  )
    return false;
  if (!row.original) return true;
  const principal =
    invoice.total - (invoice.currency === feeCurrency ? fee : 0);
  return (
    row.original.currency === invoice.currency &&
    (row.original.amount === invoice.total || row.original.amount === principal)
  );
}

/**
 * A later statement for the source account can document the same conversion. These
 * are reconciliation links only. They never create a second payment.
 */
export function conversionLeg(
  conversion: Conversion,
  payment: Payment,
  row: BankTransaction,
  bankCurrency: CurrencyCode,
) {
  if (
    conversion.fee === null ||
    payment.currency !== row.currencyCode ||
    payment.currency === bankCurrency
  )
    return null;
  const fee = conversion.feeCurrency === payment.currency ? conversion.fee : 0;
  if (row.amountMinor === payment.amount) return "receipt";
  if (row.amountMinor === fee - payment.amount) return "exchange";
  if (fee && row.amountMinor === -fee) return "fee";
  return null;
}

/**
 * Return the weighted clues shown for a candidate bill. They rank suggestions only
 * and never establish a payment.
 */
export function matchReasons(
  expense: Expense,
  payments: ExpensePayment[],
  row: BankTransaction,
) {
  const statementText = (
    row.description +
    " " +
    (row.counterparty ?? "") +
    " " +
    (row.reference ?? "")
  ).toLowerCase();
  const amount = Math.abs(row.amountMinor);
  const { remaining } = progress(payments, expense.total);
  const pending = payments.filter(
    (payment) =>
      payment.method === "bank" &&
      payment.links.reduce((sum, link) => sum + link.amount, 0) <
        payment.amount,
  );
  const reasons: [Message, number][] = [];
  if (
    row.currencyCode === expense.currency &&
    (remaining === amount ||
      pending.some(
        (payment) =>
          payment.amount -
            payment.links.reduce((sum, link) => sum + link.amount, 0) ===
          amount,
      ))
  )
    reasons.push(["Amount matches", 4]);
  if (
    pending.some((payment) => payment.date === row.date) ||
    row.date === expense.date
  )
    reasons.push(["Date matches", 2]);
  if (
    expense.supplier &&
    statementText.includes(expense.supplier.toLowerCase())
  )
    reasons.push(["Supplier matches", 2]);
  if (
    expense.reference &&
    statementText.includes(expense.reference.toLowerCase())
  )
    reasons.push(["Reference matches", 5]);
  return reasons;
}

/**
 * Sum the visible clues from matchReasons so ranking and the user’s explanation stay
 * aligned.
 */
export function matchScore(
  expense: Expense,
  payments: ExpensePayment[],
  row: BankTransaction,
) {
  return matchReasons(expense, payments, row).reduce(
    (score, [, weight]) => score + weight,
    0,
  );
}

/** Create a line with a fresh ID for a gross amount in bill minor units. */
export function newItem(amount: number): Item {
  return {
    id: crypto.randomUUID(),
    amount,
    category: "other",
    business: 10000,
    deduction: 10000,
    input: 10000,
    foreignRate: 0,
    inclusive: true,
    vat: "pending",
  };
}

/**
 * Seed an unsaved bill and its initial line. This creates no payment, match or tax
 * confirmation.
 */
export function newExpense(
  status: Expense["status"],
  day: string,
  amount = 0,
  currency: CurrencyCode = "EUR",
): Expense {
  return {
    id: crypto.randomUUID(),
    supplier: "",
    date: day,
    currency,
    total: amount,
    status,
    reference: "",
    external: false,
    documents: [],
    notes: "",
    items: [newItem(amount)],
    vatDate: null,
    serviceDate: null,
    received: null,
    invoiceChecked: false,
    valuations: [],
    confirmed: false,
    rule: null,
  };
}

/**
 * List credits with unused funds for an outstanding invoice. Prefer an exact amount
 * and currency, client name and complete invoice reference consistent with the
 * statement. Keep weaker candidates available for manual review.
 */
export function invoiceCredits(data: Finance, id: string) {
  const invoice = data.invoices.find((candidate) => candidate.id === id);
  if (!invoice) return [];
  const { outstanding } = invoiceBalances(data.ledger).balance(
    id,
    invoice.total,
  );
  if (outstanding <= 0) return [];
  const used = bankBalances(data.ledger);
  const normal = (s: string) => s.toLowerCase().trim().replace(/\s+/gu, " ");
  // Issued numbers consist of alphanumeric segments and hyphens.
  const reference = new RegExp(
    "(?<![a-z0-9-])" + normal(invoice.number) + "(?![a-z0-9-])",
  );
  return data.rows
    .flatMap((row) => {
      const available = row.amountMinor - (used.get(row.id) ?? 0);
      if (available <= 0) return [];
      const text = normal(
        [row.description, row.reference, row.counterparty].join(" "),
      );
      const suggested =
        available === outstanding &&
        row.currencyCode === invoice.currency &&
        text.includes(normal(invoice.client)) &&
        reference.test(text) &&
        matchesStatement(row, invoice, 0, row.currencyCode);
      return [{ row, available, suggested }];
    })
    .sort(
      (a, b) =>
        Number(b.suggested) - Number(a.suggested) ||
        b.row.date.localeCompare(a.row.date),
    );
}
