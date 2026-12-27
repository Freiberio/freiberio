# Complexity reduction plan

Make each business rule easy to locate, understand, change and verify. Preserve application behaviour throughout. Judge each extraction by how easily a developer can follow it, without imposing file-length targets.

## Progress and estimates

The estimates include implementation, testing and review. Phase numbers here describe the order of refactoring. The [codebase review](codebase-review.md) tracks defects and their priorities separately.

| Phase | Scope | Progress | Developer days |
| --- | --- | --- | ---: |
| [P0](#p0--regression-protection) | Regression protection | Bank command, Undo and CSV retry tests in `d820f7f` | 1–2 |
| [P1](#p1--decompose-bank-and-ledger-operations) | Bank and ledger operations | Imports, classification, tax review, expenses and invoice payments extracted in `3615041` through `1bef627` | 3–5 |
| [P2](#p2--simplify-the-bank-and-tax-interface) | Bank and tax interface | Finance decisions separated from React and local commands typed in `191113c` | 2–3 |
| [P3](#p3--simplify-the-expense-editor) | Expense editor | Editor split into sections and draft helpers extended in `666b8ca` | 2–3 |
| [P4](#p4--break-down-the-workspace-application) | Workspace application | [Workspace screens and shared hooks](architecture.md#workspace-screens) extracted in `c73690e` | 2–3 |
| [P5](#p5--organise-accounting-calculations) | Accounting calculations | [Arithmetic, 2026 previews and reporting](architecture.md#accounting-calculations) separated | 3–5 |
| [P6](#p6--improve-naming-and-consistency) | Naming and consistency | Clarified local names across P1–P5 and [reviewed repeated checks](codebase-review.md#p6--naming-and-consistency) | 1–2 |
| [P7](#p7--review-architectural-abstractions) | Architectural review | [Review complete](architecture.md#local-dispatch-decision). Retain the local dispatcher for now. | 1–2 |
| | **P0–P7 total** | **Preliminary estimate** | **15–25** |

**After P7**, [review the documented bugs](#after-p7--review-the-documented-bugs). Estimate fixes separately once each issue has been reproduced and the intended behaviour agreed.

The first human review milestone was P0 and P1 together. The original size estimates and proposed layouts below explain the starting points. The implementation links reflect the P6 merge (`15741e3`).

## P0 — Regression protection

This summary comes from the tests added in `d820f7f`. Before moving a bank operation, establish what a successful command changes and what a failed command must leave intact.

- Use the [command scenarios](../tests/unit/bank-operations.test.ts) and [expected effects by command](testing.md#bank-operation-regression-tests) to compare saved records, revisions, history and Undo eligibility.
- Follow the [CSV retry check](../tests/browser/imports-browser.ts). A failed encrypted save leaves the preview open and the snapshot unchanged. Retrying creates the account, profile and statement row in one write.

## P1 — Decompose bank and ledger operations

The original [bank.ts](../src/lib/vault/bank.ts) was about 1,080 lines. Its `applyChange` function handled 16 actions. The proposal split them by responsibility, introducing a module only where it had a clear job.

### Original proposal

```text
src/lib/vault/
├── bank.ts
└── bank/
    ├── commands.ts
    ├── imports.ts
    ├── profiles.ts
    ├── classifications.ts
    ├── expenses.ts
    ├── payments.ts
    ├── receivables.ts
    ├── conversions.ts
    ├── reversals.ts
    └── history.ts
```

### Extraction order and current handlers

The plan called for a separate reviewable change per step. The implementation grouped related steps into four commits and kept the handlers beside `bank.ts`.

| Step | Operation | Risk | Where to read it |
| --- | --- | --- | --- |
| 1 | Import profile management | Low | [saveImportProfile and deleteImportProfile](../src/lib/vault/bank-imports.ts) |
| 2 | CSV import and import reversal | Low–medium | [importStatement and undoImport](../src/lib/vault/bank-imports.ts) |
| 3 | Classification and reopening | Medium | [classifyTransaction](../src/lib/vault/bank-classifications.ts) and [reopenReview](../src/lib/vault/bank-tax-review.ts) |
| 4 | Bulk expense confirmation | Medium | [confirmExpenses](../src/lib/vault/bank-tax-review.ts) |
| 5 | Expense creation, editing and deletion | Medium–high | [saveExpense and deleteExpense](../src/lib/vault/bank-expenses.ts) |
| 6 | Payment matching and unlinking | Medium–high | [linkBills and unlinkExpensePayment](../src/lib/vault/bank-expenses.ts) |
| 7 | Invoice payment allocation | High | [allocateInvoicePayments](../src/lib/vault/bank-sales.ts) and [shared payment operations](../src/lib/vault/bank-payments.ts) |
| 8 | Foreign currency settlement and review | High | [recordInvoiceReceipt](../src/lib/vault/bank-sales.ts) and [reviewSale](../src/lib/vault/bank-tax-review.ts) |
| 9 | Payment reversals | High | [reverseInvoicePayment](../src/lib/vault/bank-sales.ts) |

### Shared transaction boundary

Keep [bankWrite](../src/lib/vault/bank.ts) responsible for [command validation](../src/lib/vault/bank-commands.ts), cloning the snapshot, coordinating [revision checks and history](../src/lib/vault/bank-ledger.ts), validating the complete result with `parseWorkspaceBackup` and deciding Undo eligibility. Handlers edit the private copy. The [vault client](../src/lib/vault/client.ts) publishes the result only after the encrypted save succeeds.

Immediate Undo needs the exact validated ledger object, its revision and a token. Replacing the object with an identical copy breaks the lookup. Import reversal uses saved row IDs and survives a reload.

**Completion criterion.** A developer can follow a banking operation by reading its handler and the shared transaction logic.

## P2 — Simplify the bank and tax interface

The original estimate for [bank-tax.tsx](../src/components/bank-tax.tsx) was about 2,180 lines. Several distinct workflows already had their own functions.

### Original proposal

```text
src/components/bank/
├── classification.tsx
├── incoming-payment.tsx
├── recorded-sale.tsx
├── conversion-breakdown.tsx
├── expense-matches.tsx
└── allocation-review.tsx
```

### Extraction order and current components

The components live directly under `src/components/`. The [preview decisions](architecture.md#finance-previews) live in `src/lib/` and can be tested independently of React.

1. Extract [ConversionBreakdown](../src/components/payment-conversion.tsx).
2. Extract [ExpenseMatches](../src/components/expense-matches.tsx).
3. Extract [RecordedSale](../src/components/recorded-sale.tsx).
4. Extract [Incoming](../src/components/incoming-payment.tsx).
5. Narrow [Classification](../src/components/bank-tax.tsx) to coordinating workflows. See [DirectClassification](../src/components/direct-classification.tsx) and [bank navigation and review decisions](../src/lib/bank-workflow.ts). The [size of the chooser](codebase-review.md#p2--improve-readability-in-small-tested-steps) remains a review point.
6. Share only equivalent calculations. [Incoming payments](../src/lib/incoming-payment.ts) and [recorded sales](../src/lib/sale-review.ts) share [conversionTerms and checkSettlement](../src/lib/payment-conversion.ts). Reviewing a saved payment also depends on its place in the instalment order.

Preserve component identity where it protects unsaved input, keyboard navigation, drawer behaviour and validation timing. Check the [drawer decision table](testing.md#finance-drawer-decisions) alongside the independent validation on save and restore.

**Completion criterion.** A developer can review a foreign currency payment change independently of expense matching and general transaction classification.

## P3 — Simplify the expense editor

The original estimate for `src/components/expense-editor.tsx` was about 1,510 lines. P2 began separating the draft logic and UI. P3 adopted the proposed layout under [src/components/expenses/](../src/components/expenses/).

```text
src/components/expenses/
├── expense-editor.tsx
├── expense-details.tsx
├── expense-items.tsx
├── expense-vat.tsx
├── expense-assets.tsx
├── expense-evidence.tsx
└── expense-review.tsx
```

Keep the complete draft in [ExpenseEditor](../src/components/expenses/expense-editor.tsx). Moving state at the same time as splitting the UI would make it harder to trace a lost edit. [ExpenseDetails](../src/components/expenses/expense-details.tsx) edits the shared bill details.

### Extraction order and current modules

1. Extract [read-only breakdowns and review](../src/components/expenses/expense-review.tsx).
2. Separate [receipt and evidence controls](../src/components/expenses/expense-evidence.tsx). The parent keeps the file queue alive across section changes.
3. Extract [asset configuration](../src/components/expenses/expense-assets.tsx).
4. Extract [VAT and reporting-period controls](../src/components/expenses/expense-vat.tsx).
5. Separate [individual item editing](../src/components/expenses/expense-items.tsx).
6. Isolate [draft updates](../src/lib/expense-draft.ts) such as `patchExpense`, `addExpenseItem` and `removeExpenseItem` for [independent tests](../tests/unit/expense-draft.test.ts).

Use the [editor checks](testing.md#reviewing-the-drawer-and-workspace) to review mixed-item expenses, rounding and contextual fields. Hide and restore fields to check that temporary changes preserve input.

**Completion criterion.** Each expense section has a clear responsibility, with consistent calculations and predictable state ownership.

## P4 — Break down the workspace application

[WorkspaceApp](../src/components/workspace-app.tsx) originally spanned about 2,000 lines. Start at `renderScreen` to see which [workspace screen](architecture.md#workspace-screens) receives the shared data.

### Extraction order and current modules

1. [Sidebar and navigation](../src/components/workspace/workspace-navigation.tsx) and [header](../src/components/workspace/workspace-header.tsx).
2. [Report filters and date selection](../src/components/workspace/report-filters.tsx), with [view state](../src/components/workspace/use-workspace-view.ts) and [date boundaries](../src/lib/workspace-time.ts).
3. [Client listing](../src/components/workspace/client-list.tsx).
4. [Project listing](../src/components/workspace/project-list.tsx). Both lists use [shared directory controls](../src/components/workspace/directory.tsx).
5. [Time-entry listing](../src/components/workspace/time-entries.tsx), [rows](../src/components/workspace/time-entry-row.tsx) and [selection](../src/components/workspace/time-selection.tsx).
6. [Tracker and report summaries](../src/components/workspace/time-summary.tsx) and dashboard presentation. [HomeDashboard](../src/components/home-dashboard.tsx) already loaded its own totals.
7. [Modal coordination](../src/components/workspace/workspace-dialog.tsx).
8. [Workspace loading, refresh and mutations](../src/components/workspace/use-workspace-data.ts).

The [stale edit across tabs](codebase-review.md#confirmed-lost-edit-in-two-tabs) was reproduced before and after the extraction. The later reliability phase covers it in the [save order](architecture.md#refresh-and-save-order) and [workspace tests](testing.md#workspace-screens). [Tracker totals after midnight](codebase-review.md#tracker-totals-after-midnight) are covered by P1.4.

**Completion criterion.** `WorkspaceApp` primarily coordinates navigation, shared state and the active workspace screen.

## P5 — Organise accounting calculations

### Extraction order and current modules

[accounting.ts](../src/lib/accounting.ts), [accounting-2026.ts](../src/lib/accounting-2026.ts), [rules-2026.ts](../src/lib/rules-2026.ts) and [exchange.ts](../src/lib/exchange.ts) keep their public interfaces. See the [architecture decision](architecture.md#accounting-calculations) and [rule revision policy](accounting.md#tax-rule-revisions).

- [x] Separate [integer rounding](../src/lib/accounting/calculations/rounding.ts) from decisions about what and when to round.
- [x] Isolate [distribute](../src/lib/accounting/calculations/allocation.ts). Keep the 2026 split between cost and paid input VAT in [cumulativeShares](../src/lib/accounting/2026/euer.ts). [invoiceBalances](../src/lib/ledger.ts) still supplies the cumulative amount paid before each receipt.
- [x] Keep [assetOptions and assetSchedule](../src/lib/accounting/2026/depreciation.ts) with the 2026 choices and acquisition-month rules.
- [x] Separate [purchase review](../src/lib/accounting/2026/expenses.ts), [item amounts](../src/lib/accounting/2026/items.ts), [VAT dates](../src/lib/accounting/2026/vat.ts) and [income](../src/lib/accounting/2026/income.ts). Preserve independent [ledger validation](../src/lib/ledger-validation.ts).
- [x] Separate [foreignSalePreview and conversionFees](../src/lib/accounting/2026/currency.ts) from rate arithmetic and bank settlement.
- [x] Trace [form mapping and totals](../src/lib/accounting/2026/forms.ts) through [summary](../src/lib/accounting/reporting.ts). Compare against the [annual scenarios](tax-year-testing.md) and [accounting regression tests](testing.md#accounting-regression-coverage).

**Completion criterion.** Every existing financial scenario must produce identical amounts, dates, tax fields, pending reviews and source contributions. Compare the individual contributions even when the totals match.

## P6 — Improve naming and consistency

Choose names that describe what a value means at its point of use. These examples apply to local names. Keep the keys that callers, saved records and backups expect.

| Original name | Examples in context |
| --- | --- |
| `b` | `ledger` |
| `e` | `expense` or `entry` |
| `p` | `payment` or `project` |
| `c` | `conversion` or `classification` |
| `d` | `expenseDraft` |
| `req` | `command` |
| `before` | `previousLedger`, `amountPreviouslyPaid`, `proceedsBeforeFee` or `evidence` |
| `Draft` | `ExpenseDraft` |

For example, `before` still appears in three contracts. [invoiceBalances](../src/lib/ledger.ts) returns a lookup for amounts paid earlier, [settlement](../src/lib/exchange.ts) returns proceeds before fees and [archive](../src/lib/vault/bank-ledger.ts) stores evidence for a history event.

- [x] Review names in context. Preserve persisted property names, command identifiers, historical enum values and [backup formats](backups.md).
- [x] Compare payment matching, statement limits and settlement checks. Retain independent validation at save and restore.

## P7 — Review architectural abstractions

**Recommendation** — Retain the dispatcher. P2 already moved local path construction and command serialization into [the local adapter](../src/lib/vault/local.ts). The [decision and estimates](architecture.md#local-dispatch-decision) explain when typed results would justify further work. Any replacement requires separate approval.

- [x] Trace a bank edit from [useFinance](../src/components/finance-controls.tsx) through `saveBankCommand`, `workspaceRequest`, `writeData`, `bankWrite` and `applyChange` to [encrypted publication](architecture.md#a-save-and-the-next-read).
- [x] Compare keeping the dispatcher, typing a single result and replacing the convention. Check queue order, copies, originals, errors, CSV, revisions and restore.
- [x] Record the trade-offs, separate implementation estimates and the [queued edit finding](codebase-review.md#queued-edits-across-a-lock).

## After P7 — Review the documented bugs

During P1–P7, record findings in the [codebase review](codebase-review.md) with a fictional example, the observed result and any uncertainty about the expected behaviour. If an extraction introduces a difference, stop and investigate it in that step. Keep fixes for existing defects separate.

The reliability and data integrity phase follows P7. The numbers below refer to [review priorities](codebase-review.md), separate from the refactoring phases above.

- [x] **P0.1** — Protect [open forms across tabs](codebase-review.md#confirmed-lost-edit-in-two-tabs). Reject stale saves and retain the user's input.
- [x] **P0.2** — Bind [queued work](codebase-review.md#queued-edits-across-a-lock) to the submitting session and isolate delayed errors.
- [x] **P0.3** — Preserve [manual depreciation choices](codebase-review.md#manual-depreciation-can-be-replaced) across edits and flag unavailable methods for review.
- [x] **P0.4** — Review [VAT reporting periods](codebase-review.md#vat-reporting-periods) and add regression tests for invoice payments, direct income, purchases and restored decisions.
- [x] Apply [DE-2026.3 sales timing](accounting.md#vat-reporting-period) and year-based filing frequency. Keep incompatible old decisions available for review without changing the saved record.
- [x] **P0.5** — Check [every invoice and bank currency pair](../tests/unit/settlement-currencies.test.ts). Keep matches intact and exclude [unsupported settlements](accounting.md#settlement-currencies-in-2026) from automatic totals, including earlier confirmations.
- [x] **Currency stages 1 and 2** — Generalise the full conversion calculation and enable [all 16 foreign invoice currencies settled in EUR](accounting.md#settlement-currencies-in-2026) in DE-2026.5. [Stage 3](development-backlog.md#deferred-work) covers retained balances.
- [x] **P0.6** — Review [invoice corrections](codebase-review.md#financial-decisions) and preserve [affected instalment reviews](codebase-review.md#payment-reversal-history) on reversal.
- [x] **P0.6a** — Keep [address-only corrections](accounting.md#what-changes-after-a-correction) in history without withholding an otherwise complete annual VAT balance.
- [x] **P0.6b** — [Match EUR refunds](accounting.md#matching-a-customer-refund) to cancelled invoices and protect the remaining credit on edit, reversal and restore. [Correction periods and amendments](development-backlog.md#2-preserve-accounting-history-and-resolve-corrections) remain open.
- [x] **P1** — Review [classification, restored drafts and timer limits](codebase-review.md#p1--add-regression-cases-before-extending-the-affected-paths) and [tracker totals after midnight](codebase-review.md#tracker-totals-after-midnight). Check the [empty allocation input](codebase-review.md#empty-allocation-input), [order-sensitive comparisons](codebase-review.md#order-sensitive-comparisons) and [queued file list](codebase-review.md#p7--review-local-dispatch).
  - [x] **P1.1** — Reproduce [restored draft price discrepancies](codebase-review.md#restored-draft-prices) on save and issue. Tests and findings only. [Confirmation before repricing](development-backlog.md#2-preserve-accounting-history-and-resolve-corrections) remains in the backlog.
  - [x] **P1.2** — Reject [clears with a missing target](codebase-review.md#clearing-a-missing-classification) without saving a revision or replacing the last Undo.
  - [x] **P1.3** — Preserve [stopped timers](codebase-review.md#editing-a-stopped-timer) on edits with unchanged times. Check manual and storage limits, repeated clock hours and when future-ending work can be invoiced.
  - [x] **P1.4** — Refresh [Tracker totals](codebase-review.md#tracker-totals-after-midnight) at local midnight and on return to the tab, including a new week and clock changes.
  - [x] **P1.5** — Capture [queued receipt selections](codebase-review.md#p7--review-local-dispatch) at submission for expenses and external sales. Keep file validation and uploads inside the submitting session.
  - [x] **P1.6** — Handle [empty allocations](codebase-review.md#empty-allocation-input) without inventing a line or silently losing a payment.
  - [x] **P1.7** — Ignore [object field order](codebase-review.md#order-sensitive-comparisons) in expense edits and invoice approvals. Keep list order and the existing adjustment and restore checks.
- [ ] For each confirmed defect, capture the failing case, fix it in its own change and verify the expected result. Update tests that deliberately demonstrate the old behaviour. Record the outcome and link the regression test in the review.

**Completion criterion.** Each finding has a verified fix, a documented reason to retain the behaviour, or an explicit follow-up identifying the decision or evidence still needed.

## Refactoring rules

1. Give each change one responsibility.
2. Keep new functionality separate from refactoring.
3. Record defects and fix them separately.
4. Preserve financial calculations.
5. Preserve persisted data formats.
6. Add dependencies only for a demonstrated need.
7. Avoid unnecessary generic frameworks or abstraction layers.
8. Preserve meaningful comments and update documentation as code moves.
9. Keep each change independently reversible.
10. Stop and investigate any unexpected difference in behaviour.

## Validation

Run after every increment.

```sh
npm test
npm run typecheck
```

Run before completing each phase.

```sh
npm run test:annual:browser
npm run build
```

Run the relevant specialised [browser and integration checks](testing.md) alongside these commands. Record any differences and outstanding checks with the change.
