/**
 * @file Cross-record checks for the decrypted workspace and each proposed save. This
 * boundary must also accept supported historical snapshots that never passed through
 * the current forms. See workspace-backup.ts and docs/business-rules.md.
 */

import { profileOn } from "./profile-history";
import { bankTotals } from "./bank";
import { refundDebit, refundLimits } from "./invoice-refunds";
import { externalSale } from "./external-invoice";
import type { WorkspaceBackup } from "./workspace-backup";
import {
  bankBalances,
  invoiceBalances,
  matchesStatement,
  conversionLeg,
  indexLedger,
  feeStatementIndex,
  exemptFee,
  emptyLedger,
  progress,
  type Finance,
  type SalesInvoice,
} from "./ledger";
import {
  calculatorForRevision,
  conversionFees,
  nearBoundary,
  yearEndConversionFee,
} from "./accounting";
import { supportsSettlement } from "./accounting/2026/currency";
import { cashSale, invoiceTiming } from "./accounting/2026/sale-timing";
import { expenseValidationRules, reportingRules, savedReviewRules } from "./tax-rules";
import { convert, rateFromAmounts, settlement, euros } from "./exchange";
import type { CurrencyCode } from "./billing";

/**
 * Rebuild the sales view from frozen issue data and external payment facts. A later
 * edit to a client, rate or tax setting must leave old sales intact.
 */
export function finance(data: WorkspaceBackup): Finance {
  const current = data.businessProfile && profileOn(data.businessProfile);
  const versions = current?.history?.tax;
  return {
    ...(versions && { taxHistory: versions.map(({ from, values: { vatStatus, vatFrequency } }) =>
      ({ from, values: { vatStatus, vatFrequency } })) }),
    accounts: data.bankAccounts,
    ledger: data.ledger ?? emptyLedger(),
    rows: data.transactions ?? [],
    status: current?.vatStatus ?? "NOT_SET",
    vatFrequency: current?.vatFrequency ?? "NOT_SET",
    invoices: data.invoices
      .flatMap<SalesInvoice>((invoice) =>
        !invoice.issued
          ? []
          : [
              {
                id: invoice.id,
                number: invoice.issued.number,
                client: invoice.issued.buyer.name,
                country: invoice.issued.buyer.countryCode,
                currency: invoice.currencyCode as CurrencyCode,
                total: invoice.totalMinor!,
                date: invoice.issued.date,
                due: invoice.issued.due,
                serviceDate: invoice.issued.to,
                status: invoice.issued.seller.vatStatus,
                lines: invoice.lines.map((line) => ({
                  net: line.amountMinor,
                  vat: line.vatAmountMinor!,
                  rate: line.vatRateBasisPoints!,
                  reason: line.vatReasonCode,
                })),
              },
            ],
      )
      .concat(
        (data.ledger?.conversions ?? []).flatMap((conversion) =>
          conversion.external
            ? [externalSale(conversion.id, conversion.external)]
            : [],
        ),
      ),
  };
}

function requireValid(value: unknown): asserts value {
  if (!value)
    throw new Error(
      "Check payment amounts, document links and classifications.",
    );
}

/**
 * Index a collection while rejecting collisions. A silent last-write-wins map would
 * hide duplicate financial identities during restore.
 */
function byId<T extends { id: string }>(records: T[]) {
  const index = new Map(records.map((record) => [record.id, record]));
  requireValid(records.length === index.size);
  return index;
}

/**
 * Check imports, references, payment coverage, statement limits, conversion evidence
 * and saved reviews as a single graph. Requires schema-checked records from
 * parseWorkspaceBackup.
 * @throws Error on an inconsistent graph. Discard the whole candidate on failure.
 */
export function validateLedger(data: Finance) {
  const { ledger, rows } = data;
  const index = indexLedger(ledger);
  const transactions = byId(rows),
    payments = byId(ledger.payments),
    expenses = byId(ledger.expenses),
    invoices = byId(data.invoices),
    documents = byId(ledger.documents);
  if (ledger.imports) {
    byId(ledger.imports);
    const accounts = new Set(data.accounts?.map((account) => account.id));
    const seen = new Set<string>();
    const removed = new Set(
      ledger.history
        .filter((event) => event.action === "remove")
        .map((event) => event.record),
    );
    for (const batch of ledger.imports) {
      const size = batch.rowIds.length + batch.skipped;
      requireValid(
        accounts.has(batch.accountId) &&
          batch.first <= batch.last &&
          size + batch.excluded <= 10000 &&
          batch.disputed <= size,
      );
      requireValid(
        new Set(batch.currencies).size === batch.currencies.length &&
          batch.totals.every((total) =>
            batch.currencies.includes(total.currencyCode),
          ),
      );
      const active = [];
      for (const id of batch.rowIds) {
        requireValid(!seen.has(id));
        seen.add(id);
        const row = transactions.get(id);
        if (batch.undoneAt) requireValid(!row);
        else if (!row) requireValid(removed.has(id));
        else {
          requireValid(
            row.accountId === batch.accountId &&
              row.date >= batch.first &&
              row.date <= batch.last,
          );
          active.push(row);
        }
      }
      // The receipt describes the original batch. Its totals can only be
      // reconstructed while all the inserted rows are still present.
      if (active.length === batch.rowIds.length)
        requireValid(
          JSON.stringify(bankTotals(active)) === JSON.stringify(batch.totals),
        );
    }
  }
  byId(ledger.allocations);
  byId(ledger.matches);
  byId(ledger.classifications);
  byId(ledger.assets);
  byId(ledger.conversions);
  const items = byId(ledger.expenses.flatMap((expense) => expense.items));
  requireValid(
    new Set(ledger.assets.map((asset) => asset.itemId)).size ===
      ledger.assets.length &&
      ledger.assets.every((asset) => items.has(asset.itemId)),
  );
  requireValid(
    new Set(ledger.documents.map((document) => document.objectId)).size ===
      ledger.documents.length &&
      new Set(ledger.documents.map((document) => document.digest)).size ===
        ledger.documents.length,
  );
  const balances = invoiceBalances(ledger);
  // Track allocation in payment currency separately from statement coverage. An
  // unmatched payment is valid, but an unassigned payment is not.
  const assigned = new Map<string, number>(),
    linked = new Map<string, number>(),
    salePayments = new Set<string>();
  for (const allocation of ledger.allocations) {
    const payment = payments.get(allocation.paymentId);
    requireValid(payment && !assigned.has(payment.id));
    assigned.set(
      payment.id,
      (assigned.get(payment.id) ?? 0) + allocation.amount,
    );
    if (allocation.kind === "expense")
      requireValid(
        expenses.get(allocation.target)?.currency === payment.currency,
      );
    else {
      const invoice = invoices.get(allocation.target);
      requireValid(
        invoice &&
          invoice.currency === payment.currency &&
          balances.balance(invoice.id, invoice.total).received <=
            invoice.total &&
          payment.amount === allocation.amount &&
          payment.method === "bank",
      );
      salePayments.add(payment.id);
    }
  }
  const conversionPayments = new Set(
    ledger.conversions.map((conversion) => conversion.paymentId),
  );
  // Uniqueness and equal counts here, then membership below, establish
  // one review record per sale payment for summary() to look up by ID.
  requireValid(
    conversionPayments.size === ledger.conversions.length &&
      salePayments.size === conversionPayments.size,
  );
  const fees = new Set<string>();
  const externalNumbers = new Set<string>();
  for (const conversion of ledger.conversions) {
    const payment = payments.get(conversion.paymentId);
    requireValid(
      payment &&
        salePayments.has(payment.id) &&
        conversion.date >= payment.date,
    );
    const links = index.links.get(payment.id) ?? [];
    requireValid(links.length === 1);
    const match = links[0],
      row = transactions.get(match.bankId);
    requireValid(
      row &&
        row.amountMinor > 0 &&
        match.amount === payment.amount &&
        conversion.rate === match.rate,
    );
    // A provisional ratio only reconciles the two amounts. It is never a
    // documented exchange rate and cannot produce a fee or tax confirmation.
    requireValid(
      (conversion.fee === null) === (conversion.rateMethod === "net"),
    );
    if (conversion.fee === null)
      requireValid(
        !conversion.confirmed &&
          !conversion.fxReviewed &&
          !conversion.feeExpense &&
          !row.fee?.amount &&
          conversion.feeCurrency === row.currencyCode &&
          payment.currency !== row.currencyCode &&
          conversion.valuations.every(
            (valuation) => valuation.purpose !== "income",
          ),
      );
    if (conversion.oneOff)
      requireValid(
        payment.currency !== "EUR" &&
          supportsSettlement(payment.currency, row.currencyCode) &&
          (nearBoundary(payment.date) || nearBoundary(conversion.date)),
      );
    const result = settlement(
      payment.amount,
      payment.currency,
      row.currencyCode,
      conversion.rate,
      conversion.fee ?? 0,
      conversion.feeCurrency,
    );
    requireValid(result.net === match.bankAmount);
    if (conversion.rateMethod === "statement")
      requireValid(
        conversion.rate === row.rate && payment.currency !== row.currencyCode,
      );
    if (
      conversion.rateMethod === "calculated" ||
      conversion.rateMethod === "net"
    )
      requireValid(
        conversion.rate ===
          rateFromAmounts(
            payment.amount,
            payment.currency,
            match.bankAmount,
            row.currencyCode,
            conversion.fee ?? 0,
            conversion.feeCurrency,
          ),
      );
    const invoice = invoices.get(index.targets.get(payment.id)!.target)!;
    if (conversion.external) {
      const key = conversion.external.number.toLowerCase();
      requireValid(!externalNumbers.has(key));
      externalNumbers.add(key);
      requireValid(
        invoice.external &&
          invoice.id === externalSale(conversion.id, conversion.external).id &&
          payment.amount === invoice.total &&
          match.bankAmount === row.amountMinor &&
          (!conversion.external.documentId ||
            documents.get(conversion.external.documentId)?.type === "pdf"),
      );
    } else requireValid(!invoice.external);
    // Either side can be split. Restrict both cases to plain EUR because
    // no rule allocates a shared fee or exchange difference across shares.
    if (
      payment.amount !== invoice.total ||
      match.bankAmount !== row.amountMinor
    ) {
      requireValid(
        payment.currency === "EUR" &&
          row.currencyCode === "EUR" &&
          conversion.rate === "1" &&
          !conversion.fee &&
          !row.fee?.amount &&
          !row.original &&
          !conversion.valuations.length,
      );
    } else
      requireValid(
        matchesStatement(
          row,
          invoice,
          conversion.fee ?? 0,
          conversion.feeCurrency,
        ),
      );
    if (conversion.confirmed) {
      const calculator = calculatorForRevision(
        savedReviewRules(conversion, payment.date)?.id,
      );
      if (calculator && calculator.revision !== "DE-2026.2" && invoiceTiming(invoice) === "receipt")
        requireValid(ledger.cashVatAcknowledged);
      requireValid(
        calculator &&
          !calculator.invoicePreview(
            invoice,
            payment,
            conversion,
            row.currencyCode,
            balances.before(payment.id),
          ).reason,
      );
    } else requireValid(conversion.rule == null);
    requireValid(
      conversion.valuations.every(
        (valuation) =>
          valuation.currency === payment.currency &&
          (valuation.purpose === "vat" || valuation.purpose === "income") &&
          euros(payment.amount, valuation) > 0,
      ) &&
        new Set(conversion.valuations.map((valuation) => valuation.purpose))
          .size === conversion.valuations.length,
    );
    // A conversion charge has its own expense for reporting. Sharing that expense
    // across settlements would make reversal remove another payment's evidence.
    if (conversion.fee) {
      requireValid(conversion.feeExpense && !fees.has(conversion.feeExpense));
      fees.add(conversion.feeExpense);
      const fee = expenses.get(conversion.feeExpense);
      requireValid(
        fee &&
          fee.total === conversion.fee &&
          fee.currency === conversion.feeCurrency &&
          fee.items.length === 1 &&
          fee.items[0].category === "conversion",
      );
      const feeDraft = index.draft(fee);
      requireValid(
        feeDraft.payments.length === 1 &&
          feeDraft.payments[0].method === "conversion" &&
          feeDraft.payments[0].amount === fee.total &&
          feeDraft.payments[0].date === conversion.date,
      );
    } else requireValid(!conversion.feeExpense);
  }
  const pairs = new Set<string>();
  for (const match of ledger.matches) {
    const row = transactions.get(match.bankId),
      payment = payments.get(match.paymentId);
    requireValid(
      payment &&
        row &&
        payment.method === "bank" &&
        row.amountMinor > 0 === salePayments.has(payment.id),
    );
    requireValid(!pairs.has(match.bankId + payment.id));
    pairs.add(match.bankId + payment.id);
    if (!salePayments.has(payment.id)) {
      requireValid(
        payment.currency === row.currencyCode
          ? match.amount === match.bankAmount && match.rate === "1"
          : convert(
              match.amount,
              payment.currency,
              row.currencyCode,
              match.rate,
            ) === match.bankAmount,
      );
    }
    linked.set(payment.id, (linked.get(payment.id) ?? 0) + match.amount);
  }
  // Each payment belongs in full to one target, even when only some of it
  // is matched. The bank-side limit is checked separately after classifications.
  for (const payment of payments.values())
    requireValid(
      assigned.get(payment.id) === payment.amount &&
        (linked.get(payment.id) ?? 0) <= payment.amount,
    );
  const feeValues = conversionFees(data);
  const statementFor = feeStatementIndex(data);
  for (const expense of expenses.values()) {
    const draft = index.draft(expense);
    const release = expense.confirmed
      ? expenseValidationRules(expense.rule, expense.currency)
      : reportingRules;
    const calculator = calculatorForRevision(release?.id);
    requireValid(calculator);
    const { assetOptions, expensePreview } = calculator;
    requireValid(
      expense.items.every(
        (item) => item.vat !== "foreign" || item.foreignRate > 0,
      ),
    );
    requireValid(
      expense.documents.every((id) => documents.has(id)) &&
        expense.documents.length === new Set(expense.documents).size,
    );
    requireValid(!expense.external || expense.reference.length);
    requireValid(!expense.feeStatementKept || exemptFee(expense));
    requireValid(
      !expense.oneOffConversionFee ||
        (fees.has(expense.id) && yearEndConversionFee(draft)),
    );
    requireValid(
      expense.valuations.every(
        (valuation) =>
          valuation.currency === expense.currency &&
          euros(expense.total, valuation) > 0,
      ) &&
        new Set(expense.valuations.map((valuation) => valuation.purpose))
          .size === expense.valuations.length,
    );
    requireValid(
      expense.items.every(
        (item) =>
          !!assetOptions(item, expense) ===
          draft.assets.some((asset) => asset.itemId === item.id),
      ),
    );
    requireValid(
      draft.assets.every((asset) =>
        assetOptions(
          expense.items.find((item) => item.id === asset.itemId)!,
          expense,
        ),
      ),
    );
    requireValid(
      draft.payments.every(
        (payment) => (payment.method === "conversion") === fees.has(expense.id),
      ),
    );
    requireValid(progress(draft.payments, expense.total).remaining >= 0);
    const preview = expensePreview(
      draft,
      feeValues.get(expense.id),
      statementFor(draft),
    );
    requireValid(preview.total.gross === expense.total);
    requireValid(
      expense.confirmed ? !preview.reasons.length : expense.rule === null,
    );
  }
  // Recheck the whole timeline on restore and on changes to receipt dates
  // or allocations, even when the refund classification itself did not change.
  const refunds = ledger.classifications.some((entry) => entry.refundInvoiceId)
    ? refundLimits(data)
    : undefined;
  const classified = new Set<string>(),
    legs = new Set<string>();
  for (const classification of ledger.classifications) {
    const row = transactions.get(classification.bankId);
    requireValid(row && !classified.has(row.id));
    classified.add(row.id);
    if (classification.refundInvoiceId) {
      requireValid(
        classification.kind === "refund" &&
          !classification.confirmed &&
          classification.vatDate === null &&
          classification.vatMinor === null &&
          refundDebit(row),
      );
      if (!refunds?.has(classification.refundInvoiceId))
        throw new Error(
          "Check the linked refund. The cancelled invoice must have enough EUR credit on each refund date.",
        );
    }
    if (classification.conversionId) {
      const conversion = ledger.conversions.find(
        (candidate) => candidate.id === classification.conversionId,
      );
      requireValid(classification.kind === "transfer" && conversion);
      const bank = transactions.get(
        index.links.get(conversion.paymentId)![0].bankId,
      )!;
      const role = conversionLeg(
        conversion,
        payments.get(conversion.paymentId)!,
        row,
        bank.currencyCode,
      );
      // The source statement can document receipt, principal and fee once
      // each. Equal-valued rows cannot both stand for the same leg.
      requireValid(role && !legs.has(conversion.id + role));
      legs.add(conversion.id + role);
    }
    requireValid(
      classification.kind === "personal" ||
        classification.amount === Math.abs(row.amountMinor),
    );
    if (row.amountMinor < 0)
      requireValid(
        [
          "personal",
          "personalTax",
          "transfer",
          "tax",
          "refund",
          "other",
        ].includes(classification.kind),
      );
    else requireValid(classification.kind !== "personalTax");
    // Older backups could mark an out-of-scope transfer as reconciled.
    // It has no postings and stays outside tax totals.
    const legacyTransfer =
      classification.kind === "transfer" &&
      classification.rule === undefined &&
      classification.confirmed;
    if (classification.receivedOn) requireValid(cashSale(classification.kind));
    if (classification.serviceDate) requireValid(classification.kind === "eu");
    if (!classification.confirmed) requireValid(classification.rule == null);
    else if (!legacyTransfer) {
      const calculator = calculatorForRevision(
        savedReviewRules(classification, row.date)?.id,
      );
      if (calculator && calculator.revision !== "DE-2026.2" && cashSale(classification.kind))
        requireValid(ledger.cashVatAcknowledged);
      if (calculator?.revision === "DE-2026.2")
        requireValid(!classification.receivedOn && !classification.serviceDate);
      requireValid(
        calculator &&
          !calculator.directPreview(classification, row, classification.status)
            .reason,
      );
    }
  }
  for (const [id, amount] of bankBalances(ledger))
    requireValid(amount <= Math.abs(transactions.get(id)!.amountMinor));
}
