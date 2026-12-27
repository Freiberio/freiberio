/**
 * @file Local command entry point for Bank, Expenses and tax review. One command
 * edits a private snapshot. client.ts handles the encrypted save. See
 * docs/architecture.md and the command table in docs/testing.md.
 */

import {
  undoConflict,
  emptyLedger,
  type BankSaveResult,
  type Ledger,
} from "../ledger";
import {
  parseWorkspaceBackup,
  type WorkspaceBackup,
} from "../workspace-backup";
import {
  classifyTransaction,
  releasePersonalShare,
} from "./bank-classifications";
import { bankCommandSchema, type BankCommand } from "./bank-commands";
import {
  deleteExpense,
  linkBills,
  saveExpense,
  unlinkExpensePayment,
} from "./bank-expenses";
import {
  deleteImportProfile,
  importStatement,
  removeTransaction,
  saveImportProfile,
  undoImport,
} from "./bank-imports";
import { archive, beginBankChange } from "./bank-ledger";
import {
  allocateInvoicePayments,
  recordInvoiceReceipt,
  reverseInvoicePayment,
} from "./bank-sales";
import { confirmExpenses, reopenReview, reviewSale } from "./bank-tax-review";
import { invalid } from "./workspace";

const uuid = () => crypto.randomUUID();

// A single inverse belongs to the exact validated snapshot installed after a
// successful save. Never accept ledger data from an Undo button or carry a
// chain of old snapshots through subsequent edits, restores or vault locks.
const inverses = new WeakMap<
  Ledger,
  {
    token: string;
    action: string;
    prior: Omit<Ledger, "revision" | "history" | "documents">;
  }
>();

/**
 * Build a validated candidate snapshot and the UI result for one command.
 * The caller still has to commit the encrypted save. Keep the returned
 * ledger instance intact because a single-use Undo is tied to its identity.
 * @throws On invalid input, a stale revision or an inconsistent result.
 *   The original snapshot remains unchanged.
 */
export function bankWrite(snapshot: WorkspaceBackup, input: unknown) {
  const command = bankCommandSchema.parse(input);
  const previousLedger = snapshot.ledger ?? emptyLedger();
  const data = structuredClone(snapshot);
  if (command.action === "undo") {
    const inverse = inverses.get(previousLedger);
    if (
      !inverse ||
      command.revision !== previousLedger.revision ||
      inverse.token !== command.token
    )
      invalid(undoConflict, 409);
    const restoredLedger = data.ledger!;
    // Keep uploaded originals and the append-only audit history.
    // A first confirmation can introduce an optional acknowledgement.
    delete restoredLedger.cashVatAcknowledged;
    Object.assign(restoredLedger, inverse.prior);
    restoredLedger.revision++;
    archive(restoredLedger, command.token, "undo", {
      action: inverse.action,
      revision: command.revision,
    });
    return {
      backup: parseWorkspaceBackup(data),
      result: { ok: true, undone: true, revision: restoredLedger.revision },
    };
  }
  const result = applyChange(data, command);
  const backup = parseWorkspaceBackup(data);
  const validatedLedger = backup.ledger!;
  result.revision = validatedLedger.revision;
  // These commands return no immediate Undo token. A batch has a separate reversal
  // path based on saved row IDs that survives a reload.
  if (
    command.action === "import" ||
    command.action === "undoImport" ||
    command.action === "profile" ||
    command.action === "deleteProfile" ||
    command.action === "remove" ||
    command.action === "confirm"
  )
    return { backup, result };
  const { history, documents, revision, ...prior } = previousLedger;
  if (
    command.action === "expense" &&
    !previousLedger.expenses.some(
      (expense) => expense.id === command.expense.id,
    )
  ) {
    // Undoing a new bank allocation must not delete the bill or its evidence.
    if (!command.payments.some((payment) => payment.links.length))
      return { backup, result };
    const expense = validatedLedger.expenses.find(
      (candidate) => candidate.id === command.expense.id,
    )!;
    prior.expenses = [
      ...prior.expenses,
      { ...expense, confirmed: false, rule: null },
    ];
    prior.assets = validatedLedger.assets;
    result.notice =
      "Expense created. Undo keeps the bill and removes its payments.";
  }
  const token = uuid();
  inverses.set(validatedLedger, { token, action: command.action, prior });
  result.undo = { action: "undo", token, revision: validatedLedger.revision };
  return { backup, result };
}

/**
 * Mutate only bankWrite's private copy. One command can change several records under
 * one ledger revision. parseWorkspaceBackup checks the complete graph afterwards, so
 * no branch has to roll back partial edits.
 */
function applyChange(
  data: WorkspaceBackup,
  command: Exclude<BankCommand, { action: "undo" }>,
): BankSaveResult {
  beginBankChange(data, command.revision);
  const { ledger } = data;
  // Release the old personal amount before any handler measures the unused balance.
  // Keep both steps under the same ledger revision.
  if (
    command.action === "expense" ||
    command.action === "receipt" ||
    command.action === "allocate"
  )
    releasePersonalShare(ledger, command);

  switch (command.action) {
    case "import":
      return importStatement(data, command);
    case "undoImport":
      return undoImport(data, command.id);
    case "profile":
      return saveImportProfile(data, command.accountId, command.profile);
    case "deleteProfile":
      return deleteImportProfile(data, command.id);
    case "remove":
      return removeTransaction(data, command.id);
    case "classify":
      return classifyTransaction(data, command);
    case "reopen":
      return reopenReview(ledger, command);
    case "confirm":
      return confirmExpenses(data, command.ids);
    case "reviewSale":
      return reviewSale(data, command);
    case "expense":
      return saveExpense(data, command);
    case "deleteExpense":
      return deleteExpense(ledger, command.id);
    case "unlink":
      return unlinkExpensePayment(data, command);
    case "bills":
      return linkBills(data, command);
    case "allocate":
      return allocateInvoicePayments(data, command);
    case "receipt":
      return recordInvoiceReceipt(data, command);
    case "reverse":
      return reverseInvoicePayment(ledger, command);
  }
}
