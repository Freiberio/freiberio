# Codebase review and follow-up priorities

Reviewed 25–26 December 2026 against the development version with payload format 8 and tax rules DE-2026.2. The findings below describe the current behaviour. Proposed changes need their own decisions and tests. The [release plan](development-backlog.md#release-plan) tracks readiness for real data.

Record defects found during the refactoring here. The [complexity reduction plan](complexity-reduction-plan.md#after-p7--review-the-documented-bugs) schedules a review of open findings after P7. The priorities below describe the urgency of each finding independently of the refactoring phases.

**Evidence.** The client edit and the VAT period choice were reproduced in a browser with simulated routing and storage. The [queued edit](#queued-edits-across-a-lock) used the local app with simulated vault storage. Other worked examples were exercised through TypeScript functions in memory with fictional fixtures. UI reachability may vary. Other findings come from reading the implementation and tests. Tax, security and recovery still require independent review.

## P0 · Resolve before relying on the figures or storing real records

### Confirmed lost edit in two tabs

**Saving an old client form can silently undo a newer change.** Reproduced with two isolated browser tabs rendering [WorkspaceApp](../src/components/workspace-app.tsx), the actual [vault client](../src/lib/vault/client.ts) and an in-memory encrypted store that checks the expected revision. Routing and HTTP storage were simulated.

1. Open the same client in both tabs at revision 1. Edit the notes in tab A.
2. Rename the client in tab B and save. Revision 2 contains the new name.
3. Wait until tab A's client list shows the new name. The open form still contains the original name.
4. Save the note in A. Revision 3 contains the new note **and the old name**. Both saves report success.

[ClientForm](../src/components/forms.tsx) submits every field from the older dialog. Refresh has already loaded revision 2, so the conditional write succeeds. [save-client](../src/lib/vault/workspace.ts) has no check against the client originally opened.

**Regression coverage added 26 December 2026.** The [two-tab scenario](testing.md#workspace-screens) runs the app against an intercepted encrypted store. With the old snapshot, the first save gets a conflict and the notes stay open. After a second rename and background refresh, the list updates, the open form keeps its old name and submitting it overwrites the rename. Both outcomes were reproduced before and after the workspace split.

**First follow-up** — Preserve both changes or surface an explicit conflict while retaining unsaved input. Update the [current behaviour assertion](../tests/browser/workspace-browser.ts) with the fix. Compare [draft version checks](../src/lib/vault/invoices.ts) and [transport conflicts](../tests/unit/vault-client.test.ts). Check project, profile and time forms for the same pattern.

### Queued edits across a lock

**A submitted edit can start after the workspace locks and reopens.** Reproduced during [P7](architecture.md#local-dispatch-decision) at `15741e3` on local DDEV. Two tabs shared one isolated Brave context so B’s lock signal reached A. The check used one fictional account and an in-memory encrypted store like the [timer browser fixture](../tests/browser/timer-browser.ts).

1. Open Clients in both tabs at envelope revision 1. In A rename Home to Queued studio. Delay one focus-triggered `GET /api/vault` in A, allowing subsequent unlock requests through. Click **Save changes**. The edit waits behind the read.
2. Lock the workspace from B. A returns to the unlock screen. Unlock A with the same key while the first read is still held. No PUT has been sent.
3. Release the old read. The new session sends one PUT and displays Queued studio. The decrypted fixture contains the rename at revision 2.

[writeLocal](../src/lib/vault/local.ts) copies the command before queuing. [workspaceRequest](../src/lib/vault/client.ts) calls `current()` and reads `generation` only when its turn starts. `stillOpen` rejects the old read, then the queued edit takes the reopened session.

**Mocked client checks.** Keeping the vault locked returned 423 for both operations and sent no PUT. In a separate run, a delayed 401 from the old read locked the reopened session because `serverJson` calls `lockVault` before `refresh` can check the session. The 401 case has no browser reproduction.

**Follow-up** — Define whether a lock should cancel every operation that has yet to start. Prefer binding work to the submitting session and rejecting retired work before any upload or save. Check the effect of a late 401 separately. Extend [vault-client tests](../tests/unit/vault-client.test.ts) and the [workspace browser scenario](../tests/browser/workspace-browser.ts) with the held read, same-owner reopen and a fresh edit that must still succeed. Keep the [already sent PUT](#ownership-recovery-and-deployment) case separate.

### Financial decisions

1. **A December sale can be confirmed in Q1.** Start with `allocate(receivables([10000], [11900]), 0, 11900)` from [receivables](../tests/fixtures/receivables.ts). The service ends 1 December, issue is 2 December and payment is 10 December 2026. In Tax review open the €119 payment and select Q1 2026. [The period field](../src/components/vat-period-field.tsx) offers to return to the suggested Q4. **Complete tax review** still succeeds and saves 1 January as the period marker.

   [summary](../src/lib/accounting/reporting.ts) puts €100 at UStVA Kz 81 in Q1 and none there in Q4. EÜR retains the December payment. [taxOverview](../src/lib/tax-overview.ts) returns `incomplete: false`. [invoicePreview and directPreview](../src/lib/accounting/2026/income.ts) accept the selected date within the year. The GBP path restricts the month. [Period options](../src/lib/vat-period.ts) deliberately allow manual choices.

   **Next** — Treat this as a possible missing check. Establish which exceptions require a reason or block confirmation. Test ordinary sales, overrides, changes of frequency and restored decisions against [VAT period](../tests/unit/vat-period.test.ts) and [overview cases](../tests/unit/tax-overview.test.ts). Preserve legitimate differences between payment and VAT dates.

2. **Currency support depends on which side is foreign.** Reproduced with the same €119 invoice and a USD 130.90 credit on 10 December. Use [recordInvoiceReceipt](../src/lib/vault/bank-sales.ts) with a manual rate of 1.10 USD/EUR, same-day conversion and zero USD fee. Confirm for 2 December with no valuations. The EUR payment passes the ordinary sale checks, posts €100 plus €19 and leaves no pending review. [invoicePreview](../src/lib/accounting/2026/income.ts) selects the foreign path by payment currency. No separate foreign balance valuation follows from that confirmation.

   **Next** — Decide what the preview can claim for each invoice and bank currency pair. Test both directions, retained foreign balances, fees and reversals alongside [sterling](../tests/unit/sterling.test.ts). Have a tax professional review the [2026 line choices](accounting.md#confirming-a-gbp-receipt-in-2026), timing, reverse charge, assets and year-end rent against original documents and forms.

3. **Corrections lack a complete tax history.** [invoiceBalances](../src/lib/ledger.ts) can show credit after cancellation. [taxOverview](../src/lib/tax-overview.ts) treats any adjustment in the ledger as a reason for incompleteness, including an address correction, without narrowing by report year. The system has no filed snapshot or period lock. A live estimate can change after a correction or restore.

   **Next** — Decide the effect of each adjustment on each return. Trace a paid cancellation, a later refund, an address correction and a replacement across a year boundary. Compare the original, correction and net amount per source. Extend [adjustment tests](../tests/unit/invoice-adjustments.test.ts) before the [submission work](accounting.md#period-locks-and-corrections).

### Ownership, recovery and deployment

4. **A successful save spans several systems.** [The browser](../src/lib/vault/client.ts) can lose the response to a committed write. [The transaction](../src/app/api/vault/route.ts) commits inventory and ciphertext in MySQL, while the actual files live [on disk](../src/lib/vault/object-store.ts). An unlocked restore compares issued history. [Lost-key replacement](backups.md#if-every-key-is-lost) cannot do so. [Database setup](development.md#existing-databases) provides no general upgrade path.

   **Next** — Rehearse restoring matching SQL and file backups on a clean disposable host, including an older payload and failed uploads. Drop a save acknowledgement, reopen and check the number sequence before retrying. Compare original file digests, invoice history and yearly results. Add an upgrade and rollback procedure with measured recovery time. Start from [integration checks](../tests/integration/encryption-integration.ts) and [receipt tests](../tests/unit/receipts.test.ts).

5. **Account access and data access have different failure modes.** [Account hooks](../src/lib/auth.ts), [owner resolution](../src/lib/workspace.ts), [vault handlers](../src/app/api/vault/) and [browser key handling](../src/lib/vault/crypto.ts) must agree. The server delivers the script that runs while the data is readable. Session recovery alone cannot restore the key. Account metadata and exported plaintext have separate exposure.

   **Next** — Arrange independent review of first-owner enrolment, session revocation, origin checks, delivered scripts, local key wrapping, logs and deployment settings. Rehearse two isolated owners and mailbox recovery with a still-locked workspace. See the [security checklist](development-backlog.md#privacy-and-security-safeguards) and [authentication tests](authentication.md#implementation-and-verification).

## P1 · Add regression cases before extending the affected paths

| Finding | Evidence and next check |
| --- | --- |
| **Reversals omit later review changes from history.** | In the [two-instalment scenario](../tests/unit/bank-operations.test.ts), reversing the first €9.99 payment clears the second payment’s confirmation and rule. [reverseInvoicePayment](../src/lib/vault/bank-sales.ts) archives the reversed payment but omits the previous review of the later instalment. By comparison, [reconcileInstalments](../src/lib/vault/bank-payments.ts) archives affected confirmations after a date change. Immediate Undo restores both payments. Decide whether reversal history should also record each affected review. |
| **Clearing a missing classification reports success.** | Reproduced on 26 December 2026 through [bankWrite](../src/lib/vault/bank.ts). Send `classify` with `entry: null`, the current revision and a bank ID absent from the workspace. [classifyTransaction](../src/lib/vault/bank-classifications.ts) also accepts an existing row with no classification. Both return success and Undo, advance the revision and leave records and history unchanged. UI reachability is unverified. Decide whether a missing row should signal a conflict and whether a repeated clear should consume a revision. |
| **Restored draft amounts can disagree with their own saved rate.** | Reproduced by changing only `unitRateMinor` from 6000 to 6001 on the first line of [exampleBackup](../tests/fixtures/workspace-backup.ts). [parseWorkspaceBackup](../src/lib/workspace-backup.ts) accepts 6002, while [lineAmount](../src/lib/invoices.ts) gives 6003 for 3,601 seconds. [checkDocument](../src/lib/invoice-issue.ts) checks issued lines more strictly. Define how to flag historical inconsistencies before editing or issuing. Cover [older drafts](../tests/unit/workspace-backup.test.ts) without silently repricing history. |
| **A stopped timer can be too long to edit.** | Reproduced by starting 32 days back and stopping. [workspaceWrite](../src/lib/vault/workspace.ts) stores 2,764,800 seconds and the snapshot reopens. Changing only the description fails because [duration](../src/lib/validation.ts) caps manual entries and edits at 31 days. Separately, a two-hour manual entry ending one hour ahead adds 7,200 seconds to Reports and appears in the draft picker. [Home](../src/lib/vault/data.ts) shows zero ready and issue waits. Decide the long-timer policy and make the future-end distinction explicit in [workspace tests](../tests/unit/vault-data.test.ts). |
| **A second year needs more than a rules table.** | [accounting.ts](../src/lib/accounting.ts) re-exports 2026 functions. [summary](../src/lib/accounting/reporting.ts) uses the reporting calculator for review when a year lacks a worksheet. [Taxes](../src/components/taxes.tsx) reads help and descriptions from `reportingRules`. [Exchange data](../src/lib/exchange.ts) fixes the URL, title and month keys to 2026. Test two years side by side, including old confirmations, January rent attributed to December, field help and missing rates. Follow [adding a tax year](accounting.md#adding-a-tax-year). |
| **Capacity is unmeasured.** | [refresh](../src/lib/vault/client.ts) fetches a whole envelope even at an unchanged revision. The workspace polls every 30 seconds and [Home](../src/components/home-dashboard.tsx) has a 60-second refresh. A bank save clones and validates a graph, then serializes and encrypts it. The [64 MiB plaintext](../src/lib/workspace-backup.ts) and [90 MiB request](../src/lib/vault/format.ts) limits do not establish comfortable use. Measure bytes, peak memory and latency with the [planned stress data](tax-year-testing.md#planned-stress-tests) before changing persistence. |

### Manual depreciation can be replaced

Reproduced on 26 December 2026 with [a draft test](../tests/unit/expense-draft.test.ts) and the pre-refactor code. A €119 gross furniture purchase on 20 March 2026 with €19 input VAT, full business use and eight-year straight-line depreciation shows €10.42 for the first year. Change just the bill date to 21 March. [patchExpense](../src/lib/expense-draft.ts) keeps the asset acquisition date but reapplies the low-value asset suggestion, drops the recorded source and changes the estimate to €100. This is a draft preview. Saving and tax confirmation are separate decisions.

**Follow-up** — Decide when to retain an explicit choice and when to ask for a new review. Check date, amount and VAT status edits on bills with several assets. Merely hiding a manual field by switching methods already preserves its value.

## P2 · Improve readability in small, tested steps

Reviewed again on 26 December 2026. The [drawer decision table](testing.md#finance-drawer-decisions) and [module index](architecture.md#module-index) now separate preview rules from UI state and independent validation. Components call [typed local operations](../src/lib/vault/local.ts). The underlying dispatcher still uses JSON and local responses to preserve queue, CSV and error behaviour.

**Remaining review points** include the size of [the bank chooser](../src/components/bank-tax.tsx), response types outside bank saves and [order-sensitive comparisons](architecture.md#comparing-saved-records). A reordered issue request can fail even with equivalent fields. Decide whether to accept that input separately from the rule protecting the order of issued invoice lines. The financial and stale-edit findings above remain open.

## P3 · Simplify the expense editor

The [expense sections](architecture.md#expense-editor) share a single parent draft. [Draft and drawer checks](testing.md#reviewing-the-drawer-and-workspace) cover rounding, mixed VAT, evidence and temporary field visibility. The [manual depreciation finding](#manual-depreciation-can-be-replaced) remains open.

## P4 · Break down the workspace application

[WorkspaceApp](../src/components/workspace-app.tsx) routes the active screen and shares state across [the workspace components](architecture.md#workspace-screens). The [two-tab issue](#confirmed-lost-edit-in-two-tabs) remains open.

### Tracker totals after midnight

Reproduced before and after the split with a simulated Berlin clock and fictional data. Open Tracker on 1 December 2026 at 23:59 with two hours of completed time. Advance to 00:01 on 2 December and refresh from the header. Today still shows two hours. [useWorkspaceView](../src/components/workspace/use-workspace-view.ts) caches the start of the day and Monday until the page, filters or section change. [The clock](../src/components/workspace/use-workspace-clock.ts) advances independently.

**Follow-up** — Recompute boundaries on date rollover. Test a Monday transition, returning to a sleeping tab and daylight saving changes.

## P5 · Organise accounting calculations

The [accounting modules](architecture.md#accounting-calculations) keep the same preview and reporting interfaces. The [financial decisions](#financial-decisions) and [manual depreciation issue](#manual-depreciation-can-be-replaced) remain open.

### Empty allocation input

Reproduced before and after extraction on 26 December 2026. Calling [distribute](../src/lib/accounting/calculations/allocation.ts) with `([], 1)` returns `[1]` because the recursive base case treats an empty range as one line. No affected worksheet was found. [invoicePreview](../src/lib/accounting/2026/income.ts) rejects an empty invoice, [saved expenses](../src/lib/ledger.ts) require an item and [cumulativeShares](../src/lib/accounting/2026/euer.ts) maps over the original items, so it returns `[]` for that input.

**Follow-up** — Before reusing the helper with potentially empty inputs, decide whether to reject them or return no shares. Cover zero and positive payments separately in the [allocation tests](../tests/unit/accounting-arithmetic.test.ts).

## P6 · Naming and consistency

The [finance previews](architecture.md#finance-previews) repeat some checks for different reasons. Review these distinctions before sharing more code.

- **Payment matching.** [rankExpenseMatches](../src/lib/expense-links.ts) and [billPairs](../src/lib/bill-pairs.ts) both look for bank payments with an unmatched balance and no link to this row. That eligibility check could be shared. Keep the selection rules separate. The manual picker can offer several payments on one bill. A pair suggestion skips the bill when more than one payment qualifies.
- **Statement limits.** [expenseAllocations](../src/lib/ledger.ts) subtracts the saved links before applying the draft. [validateLedger](../src/lib/ledger-validation.ts) checks the entire resulting graph, including restored backups. Payment coverage uses `link.amount` in bill currency. Statement coverage uses `link.bankAmount` in bank currency.
- **Invoice receipts.** [checkSettlement](../src/lib/payment-conversion.ts) can report a mismatch while the user is typing. [recordInvoiceReceipt](../src/lib/vault/bank-sales.ts) recomputes the net credit before writing. Both use [settlement](../src/lib/exchange.ts). Keep the independent checks so a command can be validated without the drawer.

## P7 · Review local dispatch

The [architecture review](architecture.md#local-dispatch-decision) recommends retaining the dispatcher. Prioritise the [queued edit across a lock](#queued-edits-across-a-lock) independently of any interface changes.

**The command and its files have different lifetimes.** In an in-memory check, [saveBankCommand](../src/lib/vault/local.ts) received a fictional expense and one PDF. Changing the supplier and emptying the same file array immediately after submission saved the original supplier with no attachment. The command had already been serialized. File staging read the array later. The [expense editor](../src/components/expenses/expense-evidence.tsx) replaces its array and [incoming payments](../src/components/incoming-payment.tsx) create a fresh one. No dropped attachment was reproduced through either UI. Before adding another caller, decide whether to copy the list on submission and cover that choice in [vault-client tests](../tests/unit/vault-client.test.ts).

## Remaining documentation gaps

The [map](architecture.md), [rule index](business-rules.md) and [worked traces](CODEBASE_READING_GUIDE.md) explain the current paths. Future evidence belongs with the feature it verifies. Record decisions on the flagged dates and currencies alongside the year rules, a tested database upgrade and joint restore procedure in the operational guides, and independent form checks and measured limits with the [annual test plan](tax-year-testing.md). Retire findings as decisions and tests replace them.
