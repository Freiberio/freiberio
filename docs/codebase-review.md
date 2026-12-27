# Codebase review and follow-up priorities

Reviewed 25–27 December 2026 against the development version with payload format 8 and tax rules DE-2026.2 through DE-2026.5. Resolved findings retain the original failure and link to regression tests. Open findings still need decisions or evidence. The [release plan](development-backlog.md#release-plan) tracks readiness for real data.

Record defects found during the refactoring here. The [complexity reduction plan](complexity-reduction-plan.md#after-p7--review-the-documented-bugs) schedules a review of open findings after P7. The priorities below describe the urgency of each finding independently of the refactoring phases.

**Evidence.** The client edit and the VAT period choice were reproduced in a browser with simulated routing and storage. The [queued edit](#queued-edits-across-a-lock) used the local app with simulated vault storage. Other worked examples were exercised through TypeScript functions in memory with fictional fixtures. UI reachability may vary. Other findings come from reading the implementation and tests. Tax, security and recovery still require independent review.

## P0 · Resolve before relying on the figures or storing real records

### Confirmed lost edit in two tabs

**P0.1 · Fixed 26 December 2026.** In tab A, edit the notes for Home. Rename Home in B, then let A refresh its list. Previously, A could save the new notes **and restore the old name**. The revision was current but the dialog still held the earlier client.

[The two-tab test](../tests/browser/workspace-browser.ts) exercises two different conflicts with an intercepted encrypted store. An old envelope fails the server revision check. After a refresh, [checkForm](../src/lib/vault/form-conflicts.ts) rejects the stale record locally before a PUT. The form retains the note. Reopening the renamed client and reapplying the note saves both changes. There is no automatic merge.

The same check protects project and time-entry edits, entry deletion, a running timer’s start and the selected business profile section. A confirmed section reload leaves other drafts intact. See [save order](architecture.md#refresh-and-save-order) and [guard tests](../tests/unit/form-conflicts.test.ts).

### Queued edits across a lock

**P0.2 · Fixed 26 December 2026.** During P7 at `15741e3`, a focus read in tab A was delayed while a rename waited behind it. Tab B locked both tabs. After A unlocked the same workspace, releasing the old read let the queued edit use the new session and advance the revision. A separate mocked 401 from an earlier read could lock the reopened workspace.

[The vault client](../src/lib/vault/client.ts) now binds work to the unlock generation at submission. [The browser scenario](../tests/browser/workspace-browser.ts) verifies zero PUTs from the queued rename and one from a new edit. [Transport tests](../tests/unit/vault-client.test.ts) cover delayed success and 401 responses, a command submitted while locked, an attachment and an encrypted export. A 401 for the active session still locks it.

A lock cannot retract a PUT already sent. [Checking uncertain outcomes](#ownership-recovery-and-deployment) remains separate work.

### Manual depreciation can be replaced

**P0.3 · Fixed 26 December 2026.** A one-day bill date correction used to change the [furniture example](accounting.md#assets-and-remaining-review-cases) from €10.42 to €100 in the first-year preview. The editor kept the acquisition date but reapplied the low-value suggestion and dropped the basis for the chosen useful life.

[The editor](architecture.md#expense-editor) now retains a saved or manually chosen method when still applicable. If the method becomes unavailable it shows a warning and requires review. [Draft tests](../tests/unit/expense-draft.test.ts) cover the €800 boundary, split purchases, VAT and currency changes and saving and reopening through `bankWrite`. [The drawer test](../tests/browser/drawer-browser.ts) checks the correction and temporary loss of eligibility in both languages. Previously overwritten choices cannot be inferred from the current bill.

### Financial decisions

1. **P0.4 · Fixed 27 December 2026.** A December sale could be confirmed in Q1 with no pending review. [Sales VAT timing](#vat-reporting-periods) now follows the applicable event. Conflicting saved decisions stay available for review.

2. **P0.5 · Fixed 27 December 2026.** Under DE-2026.3 a €119 invoice credited as $130.90 on 10 December at 1.10 USD/EUR with no fee could post €100 plus €19 without valuing the USD balance. The [regression test](../tests/unit/settlement-currencies.test.ts) reproduced this for all 16 non-EUR destinations. DE-2026.4 checks [both currencies](accounting.md#settlement-currencies-in-2026). That revision accepted only EUR and qualifying GBP invoices credited in EUR. The [payment drawer](../tests/browser/settlement-currencies-browser.ts) keeps the match and flags older decisions for separate reporting.

   **Currency stages 1 and 2 · 27 December 2026.** DE-2026.5 uses one full-conversion calculation for the 16 foreign invoice currencies settled in EUR. [Rate, precision and fee tests](../tests/unit/foreign-settlements.test.ts) cover monthly suggestions and daily evidence. A foreign bank credit still needs separate reporting.

   **Still open** — Verify [retained foreign balances](development-backlog.md#deferred-work) before extending automatic reporting. Have a tax professional review the [2026 line choices](accounting.md#confirming-a-gbp-receipt-in-2026), timing, reverse charge, assets and year-end rent against original documents and forms.

3. **P0.6 · Reviewed 27 December 2026.** The [adjustment tests](../tests/unit/invoice-adjustments.test.ts) trace a paid cancellation, a later partial refund, an address correction and a replacement across year end. A January correction used to be absent from the tax year selector if it was the year's only document. [taxOverview](../src/lib/tax-overview.ts) now includes that year without enabling a calculation.

   **P0.6a · Fixed 27 December 2026.** A street correction used to block the annual VAT balance. Among invoice adjustments, only cancellations and replacements now trigger that safeguard. [The adjustment tests](../tests/unit/invoice-adjustments.test.ts) also check that unrelated reviews stay open.

   **P0.6b · Fixed 27 December 2026.** The displayed credit used to ignore every repayment. [Refund matching](accounting.md#matching-a-customer-refund) now deducts explicitly linked EUR debits. The [regression cases](../tests/unit/invoice-refunds.test.ts) cover a zero balance, earlier and later receipts, overpayment, Undo and restore.

   **Still open** — Unlinked refunds are absent from the credit calculation. Check the actual bank records before repaying a customer. The [worked example](accounting.md#what-changes-after-a-correction) preserves the original postings. Which return to correct, how much to adjust and how to preserve a [filed snapshot and locks](accounting.md#period-locks-and-corrections) still need review.

#### VAT reporting periods

**Original failure under DE-2026.2.** For a €119 domestic sale completed on 1 December, issued on 2 December and paid on 10 December 2026, the period selector could store 1 January. This moved €100 taxable base (Kz 81) and €19 VAT from Q4 to Q1. Annual Kz 177, EÜR and the empty review queue gave no indication of the error. A later frequency change could display that quarter marker as January.

**DE-2026.3.** [Sales timing](../src/lib/accounting/2026/sale-timing.ts) and [ledger validation](../src/lib/ledger-validation.ts) enforce the [2026 policy](accounting.md#vat-reporting-period). Ordinary 19% and 7% payments use the original receipt day. Qualifying EU B2B services use completion in both EUR and GBP. Direct entries carry any corrected receipt day or required service day separately. Changing [filing frequency](accounting.md#dated-business-settings) leaves the ledger intact. Purchases keep their [own timing tests](../tests/unit/accounting.test.ts).

**Settings regressions.** Saving a frequency and a tax number together on 1 January must keep both edits. If 2027 was already set to yearly, changing 2026 first to yearly and then to monthly must preserve the 2027 choice. [Profile history](../src/lib/profile-history.ts) keeps that boundary. The [history tests](../tests/unit/tax-history.test.ts) cover restore and backdated changes. The [settings browser test](../tests/browser/settings-history-browser.ts) also cancels a save and checks the untouched encrypted data.

**Check older workspaces.** Restore accepts the old rule and date. The active preview excludes the whole sale if the recorded month conflicts or the required EU service date is absent. Inspect the original documents, correct the source if needed and explicitly reconfirm. The [regression cases](../tests/unit/sale-vat-period.test.ts) check the archived decision and surviving match. The [browser checks](../tests/browser/sale-vat-period-browser.ts) verify the stored result after decryption. For [direct income](../tests/browser/bank-categorisation-browser.ts) the expanded bank row must show the pending review even when the ledger retains a historical confirmation.

**Limits.** The app cannot verify permission for cash VAT or detect an earlier receipt in an untracked account. Outstanding special sales can need reporting before receipt. A single payment with conflicting timing rules stays pending. Review these cases independently. Previously filed returns still need a separate [correction process](accounting.md#period-locks-and-corrections).

#### Payment reversal history

**P0.6 · Fixed 27 December 2026.** Reversing the first of two €9.99 payments cleared the second confirmation and its rule without preserving either. [Reversals and date edits](architecture.md#instalment-review-history) now archive each affected review before clearing it. The [rounding case](../tests/unit/bank-operations.test.ts) checks €1.59 becomes €1.60 VAT on reconfirmation. The [grouped case](../tests/unit/receivables.test.ts) checks the selected payment, later reviews, pending shares, restore and Undo.

### Ownership, recovery and deployment

4. **A successful save spans several systems.** [The browser](../src/lib/vault/client.ts) can lose the response to a committed write. [The transaction](../src/app/api/vault/route.ts) commits inventory and ciphertext in MySQL, while the actual files live [on disk](../src/lib/vault/object-store.ts). An unlocked restore compares issued history. [Lost-key replacement](backups.md#if-every-key-is-lost) cannot do so. [Database setup](development.md#existing-databases) provides no general upgrade path.

   **Next** — Rehearse restoring matching SQL and file backups on a clean disposable host, including an older payload and failed uploads. Drop a save acknowledgement, reopen and check the number sequence before retrying. Compare original file digests, invoice history and yearly results. Add an upgrade and rollback procedure with measured recovery time. Start from [integration checks](../tests/integration/encryption-integration.ts) and [receipt tests](../tests/unit/receipts.test.ts).

5. **Account access and data access have different failure modes.** [Account hooks](../src/lib/auth.ts), [owner resolution](../src/lib/workspace.ts), [vault handlers](../src/app/api/vault/) and [browser key handling](../src/lib/vault/crypto.ts) must agree. The server delivers the script that runs while the data is readable. Session recovery alone cannot restore the key. Account metadata and exported plaintext have separate exposure.

   **Next** — Arrange independent review of first-owner enrolment, session revocation, origin checks, delivered scripts, local key wrapping, logs and deployment settings. Rehearse two isolated owners and mailbox recovery with a still-locked workspace. See the [security checklist](development-backlog.md#privacy-and-security-safeguards) and [authentication tests](authentication.md#implementation-and-verification).

## P1 · Add regression cases before extending the affected paths

The [reliability checklist](complexity-reduction-plan.md#after-p7--review-the-documented-bugs) also covers [Tracker rollover](#tracker-totals-after-midnight), [queued receipts](#p7--review-local-dispatch), [empty allocations](#empty-allocation-input) and [field order](#order-sensitive-comparisons).

| Finding | Evidence and next check |
| --- | --- |
| **Clearing a missing classification reported success.** | [P1.2 · Fixed 27 December 2026](#clearing-a-missing-classification). Reject a missing transaction or classification before publishing an empty edit. |
| **Restored drafts can change price on a notes edit.** | [P1.1 findings](#restored-draft-prices) cover conflicting hourly rates and VAT. A [confirmation before repricing](development-backlog.md#2-preserve-accounting-history-and-resolve-corrections) is proposed. |
| **A stopped timer could be too long to edit.** | [P1.3 · Fixed 27 December 2026](#editing-a-stopped-timer). Preserve recorded time through edits, check the storage limit and retain the existing treatment of future ends. |
| **A second year needs more than a rules table.** | [accounting.ts](../src/lib/accounting.ts) re-exports 2026 functions. [summary](../src/lib/accounting/reporting.ts) uses the reporting calculator for review when a year lacks a worksheet. [Taxes](../src/components/taxes.tsx) reads help and descriptions from `reportingRules`. [Exchange data](../src/lib/exchange.ts) fixes the URL, title and month keys to 2026. Test two years side by side, including old confirmations, January rent attributed to December, field help and missing rates. Follow [adding a tax year](accounting.md#adding-a-tax-year). |
| **Capacity is unmeasured.** | [refresh](../src/lib/vault/client.ts) fetches a whole envelope even at an unchanged revision. The workspace polls every 30 seconds and [Home](../src/components/home-dashboard.tsx) has a 60-second refresh. A bank save clones and validates a graph, then serializes and encrypts it. The [64 MiB plaintext](../src/lib/workspace-backup.ts) and [90 MiB request](../src/lib/vault/format.ts) limits do not establish comfortable use. Measure bytes, peak memory and latency with the [planned stress data](tax-year-testing.md#planned-stress-tests) before changing persistence. |

### Restored draft prices

**P1.1 · Reproduced 27 December 2026. Behaviour unchanged.** Starting with a fresh [version 1 fixture](../tests/fixtures/workspace-backup.ts) for each case, change one field on the first draft line. Leave the stored amounts intact. These examples demonstrate how the app handles an existing discrepancy. They do not establish how often one occurs or that normal draft creation produces one.

| Changed field | Net, VAT and total on restore | After changing only the notes and saving |
| --- | --- | --- |
| Hourly rate from £60.00 to £60.01 | £60.02 + £11.40 = £71.42 | £60.03 + £11.41 = £71.44 |
| VAT rate from 19% to 16% | £60.02 + £11.40 = £71.42 | £60.02 + £9.60 = £69.62 |

[Restore](../src/lib/workspace-backup.ts) checks that the saved line amounts add up to the draft totals. The [invoice list](../src/components/invoices.tsx) shows those totals. The editor and [draft save](../src/lib/vault/invoices.ts) recalculate from the line inputs. In the first case, [pricing 3,601 seconds](../src/lib/invoices.ts) changes the rounded net by one penny. [VAT on that net](../src/lib/vat.ts) also rounds up by a penny.

**Where the figures first diverged.** Both examples already contained a mismatch before export. JSON restore and encryption round trips preserved it. The original £71.42 draft stayed unchanged even after changing business, client and project rate defaults. Saving consistent inputs from the outset also kept the £71.44 and £69.62 totals stable.

In a one-off check, 1,785 fresh drafts kept their line amounts and totals through local save, JSON restore, encryption, decryption and a notes-only save. The check covered 17 currencies, six tracked durations and one manual quantity, five rates including zero, and VAT unset, 7% or 19%. We found no creation path that produced the mismatch in those cases. Its origin in any historical draft remains unknown.

The [browser test](../tests/browser/invoice-browser.ts) checks the first case on English desktop and German mobile. Opening the draft and returning from review preserves the saved amounts. Review blocks issue, but saving a notes edit writes the recalculated total. The [issue test](../tests/unit/invoice-issue.test.ts) verifies that an earlier approval cannot consume a number or bill the linked time. The [save tests](../tests/unit/vault-data.test.ts) record both discrepancies.

**Follow-up.** The stored figures alone cannot identify which value is correct. The [proposed safeguard](development-backlog.md#2-preserve-accounting-history-and-resolve-corrections) would let the user review the difference before saving. Update the tests that reproduce repricing when the safeguard is implemented.

### Clearing a missing classification

**P1.2 · Fixed 27 December 2026.** A `classify` command with `entry: null` and the current ledger revision used to succeed even if the transaction or its classification was missing. The revision advanced and a new Undo replaced the previous one without changing any records or history. The [drawer](../src/components/bank-tax.tsx) only offers Clear for a saved classification. The failure was reproduced through the local command.

[classifyTransaction](../src/lib/vault/bank-classifications.ts) now treats a missing target as a stale edit. [Bank operation tests](../tests/unit/bank-operations.test.ts) cover an absent transaction. The [vault client test](../tests/unit/vault-client.test.ts) checks that clearing a never-classified row returns a local 409 without a PUT. The [refund test](../tests/unit/invoice-refunds.test.ts) clears a real link, retries at the new revision and verifies that the first Undo still restores the credit allocation.

### Editing a stopped timer

**P1.3 · Fixed 27 December 2026.** A 32-day timer stopped and reopened with 2,764,800 seconds, but changing its description failed the manual 31-day limit. [workspaceWrite](../src/lib/vault/workspace.ts) now supplies the saved entry to [duration](../src/lib/validation.ts). Only an exact match on both timestamps preserves a longer interval. Changing either endpoint requires a span of at most 31 elapsed days. This keeps all recorded seconds without splitting the work or relaxing manual entry limits. Linked time remains protected.

The [browser test](../tests/browser/timer-browser.ts) uses the **second** 02:03 in Berlin on 25 October 2026. A local field can omit zero seconds. Previously, parsing it again could move the start an hour earlier and lose milliseconds. [inputTimestamp](../src/lib/types.ts) recognises both representations of the unchanged time. [Validation tests](../tests/unit/validation.test.ts) also cover deliberately clearing non-zero seconds.

An extreme backdate could start a timer that failed on Stop with a generic backup error. The [format](../src/lib/workspace-backup.ts) holds up to 2,147,483,647 whole seconds. Start and Stop now check that limit. If a running timer exceeds it, correct its start and stop it again. [Workspace tests](../tests/unit/vault-data.test.ts) check the last valid millisecond and recovery after restore.

**Future ends remain intentional.** At 10:00, a Billable entry from 09:00 to 11:00 contributes 7,200 seconds to Reports and can enter a draft. [Home](../src/lib/vault/data.ts) counts it as ready at 11:00 only if still unreserved. [Issue](../tests/unit/invoice-issue.test.ts) waits until the end even when the approved service dates cover the work.

## P2 · Improve readability in small, tested steps

Reviewed again on 26 December 2026. The [drawer decision table](testing.md#finance-drawer-decisions) and [module index](architecture.md#module-index) now separate preview rules from UI state and independent validation. Components call [typed local operations](../src/lib/vault/local.ts). The underlying dispatcher still uses JSON and local responses to preserve queue, CSV and error behaviour.

**Remaining review points** include the size of [the bank chooser](../src/components/bank-tax.tsx) and response types outside bank saves. The [financial decisions](#financial-decisions) remain open.

### Order-sensitive comparisons

**P1.7 · Fixed 27 December 2026.** Moving the invoice number to the end of the approval object produced a 409 even when every value matched. In a separate expense test, the editor requested a fresh review while the bank writer preserved confirmation. The item constructor and the saved record listed identical fields in different orders.

[Invoice issue](../tests/unit/invoice-issue.test.ts) now compares both documents after strict parsing. [Expense checks](../tests/unit/expense-draft.test.ts) compare fields by name even during incomplete edits. A change to business use still reopens review. [Adjustments](../tests/unit/invoice-adjustments.test.ts) and unlocked restore already handled reordered fields through parsing. Their safeguards remain in place. See [comparison rules](architecture.md#comparing-saved-records).

## P3 · Simplify the expense editor

The [expense sections](architecture.md#expense-editor) share a single parent draft. [Draft and drawer checks](testing.md#reviewing-the-drawer-and-workspace) cover rounding, mixed VAT, evidence and temporary field visibility. [P0.3](#manual-depreciation-can-be-replaced) covers manual depreciation choices.

## P4 · Break down the workspace application

[WorkspaceApp](../src/components/workspace-app.tsx) routes the active screen and shares state across [the workspace components](architecture.md#workspace-screens). The [two-tab regression](#confirmed-lost-edit-in-two-tabs) now covers the interval between a list refresh and a form submission.

### Tracker totals after midnight

**P1.4 · Fixed 27 December 2026.** A Tracker tab left open from 23:59 on 1 December to 00:01 on 2 December kept yesterday’s two hours under Today, even after a manual refresh. [useWorkspaceView](../src/components/workspace/use-workspace-view.ts) had cached the start of the day and week until the user changed views.

[The clock](../src/components/workspace/use-workspace-clock.ts) samples device time on each tick, focus and visibility change. A new local day refreshes completed totals and the Monday boundary for running time. Each interval still belongs to its start day. The [browser regression](../tests/browser/workspace-browser.ts) crosses midnight and resumes on Monday with unsaved text. [Date tests](../tests/unit/workspace-time.test.ts) cover both Berlin clock changes.

**A save can span midnight.** Stopping a one-hour timer on Sunday and holding the PUT until Monday exposed a second problem. Both totals went to zero, then back to one hour when the write finished. `mutate` still held Sunday’s query. [useWorkspaceData](../src/components/workspace/use-workspace-data.ts) now uses the current refresh callback after a save or revision conflict. In `checkPendingStop`, the Sunday row must appear on Monday while both totals stay at zero.

## P5 · Organise accounting calculations

The [accounting modules](architecture.md#accounting-calculations) keep the same preview and reporting interfaces. The [financial decisions](#financial-decisions) remain open. [P0.3](#manual-depreciation-can-be-replaced) changed how the editor retains decisions, leaving the calculation rules intact.

### Empty allocation input

**P1.6 · Fixed 27 December 2026.** [distribute](../src/lib/accounting/calculations/allocation.ts) treated an empty range as one line. With no items it returned `[0]` for zero paid and `[1]` for one cent. Mapping the result back to the original items in `cumulativeShares` hid the extra share. No affected worksheet was found.

[Allocation tests](../tests/unit/accounting-arithmetic.test.ts) require one share per item and all paid cents accounted for. Zero paid with no items gives `[]`. A nonzero amount with no items raises `RangeError`. The [purchase](../tests/unit/accounting.test.ts) and [invoice](../tests/unit/receivables.test.ts) previews already withhold postings for empty records before calling the helper.

## P6 · Naming and consistency

The [finance previews](architecture.md#finance-previews) repeat some checks for different reasons. Review these distinctions before sharing more code.

- **Payment matching.** [rankExpenseMatches](../src/lib/expense-links.ts) and [billPairs](../src/lib/bill-pairs.ts) both look for bank payments with an unmatched balance and no link to this row. That eligibility check could be shared. Keep the selection rules separate. The manual picker can offer several payments on one bill. A pair suggestion skips the bill when more than one payment qualifies.
- **Statement limits.** [expenseAllocations](../src/lib/ledger.ts) subtracts the saved links before applying the draft. [validateLedger](../src/lib/ledger-validation.ts) checks the entire resulting graph, including restored backups. Payment coverage uses `link.amount` in bill currency. Statement coverage uses `link.bankAmount` in bank currency.
- **Invoice receipts.** [checkSettlement](../src/lib/payment-conversion.ts) can report a mismatch while the user is typing. [recordInvoiceReceipt](../src/lib/vault/bank-sales.ts) recomputes the net credit before writing. Both use [settlement](../src/lib/exchange.ts). Keep the independent checks so a command can be validated without the drawer.

## P7 · Review local dispatch

The [architecture review](architecture.md#local-dispatch-decision) recommends retaining the dispatcher. The [queue fix](#queued-edits-across-a-lock) preserves the local request interface.

**P1.5 · Fixed 27 December 2026.** An in-memory caller of [saveBankCommand](../src/lib/vault/local.ts) changed the supplier and cleared the file list after submission. The saved expense kept the original supplier but lost its PDF. Clearing two files also let an external sale skip the one-PDF limit. Neither failure was reproduced through the forms. [Expense evidence](../src/components/expenses/expense-evidence.tsx) replaces its selection and [incoming payments](../src/components/incoming-payment.tsx) pass a fresh array.

[workspaceRequest](../src/lib/vault/client.ts) now takes a shallow copy of the selection before joining the queue. This preserves order without copying file contents. [Queue tests](../tests/unit/vault-client.test.ts) clear, replace and extend the caller’s list, inspect the saved links, check reuse of identical files and reject two external PDFs before upload.

## Remaining documentation gaps

The [map](architecture.md), [rule index](business-rules.md) and [worked traces](CODEBASE_READING_GUIDE.md) explain the current paths. Future evidence belongs with the feature it verifies. Record decisions on the flagged dates and currencies alongside the year rules, a tested database upgrade and joint restore procedure in the operational guides, and independent form checks and measured limits with the [annual test plan](tax-year-testing.md). Retire findings as decisions and tests replace them.
