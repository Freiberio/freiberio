# Invoicing roadmap

Freiberio supports Freiberufler in Germany who use EÜR. Their clients can be based worldwide. All invoice features must support [English and German](translations.md). See the [release plan](development-backlog.md#release-plan) for the sequence of independent review, testing and deployment.

## Multi-currency billing

Keep the billing currency, payment, bank credit and tax valuations separate. An invoice issued in GBP retains its original amounts after payment in EUR. Record the rate direction, date, source and purpose of each valuation. A later rate refresh must leave issued invoices and recorded receipts unchanged. A client's country alone cannot determine VAT treatment.

A plain EUR bank credit can settle part of one or more EUR invoices. Converted credits and credits with fees still require one full settlement. The [2026 preview](accounting.md#settlement-currencies-in-2026) supports all 16 foreign invoice currencies converted fully into EUR after review. The [GBP example](accounting.md#confirming-a-gbp-receipt-in-2026) follows one fee through the workflow. [Retained foreign balances and partial or pooled exchanges](development-backlog.md#deferred-work) remain future work.

## Current implementation scope

- Business identity, German address (country stored automatically as DE), tax references, optional payment details, payment terms and a default hourly rate/currency. Client countries remain selectable.
- Client invoice recipient names, billing addresses, billing email, tax references and preferred billing currency.
- Client and project hourly rates stored in integer minor units with their currency. Rate precedence is project → client → business default, skipping rates in a different currency. A blank rate inherits the next matching rate; zero is an explicit zero rate. Inherited rates remain dynamic until they are copied into a draft; saved draft lines retain their own quantities, rates and amounts.
- GBP is the starting billing currency. Changing currency never silently converts or relabels a saved rate.
- Draft invoices from completed Billable entries or manual lines, grouped by project/rate or shown individually. Each draft uses one currency. No separate draft title or invoice period is required. The Billable time picker shows all completed Billable entries by default and offers an optional period filter. This filter is separate from future invoice issue dates, due dates and service dates. Existing saved period values are retained for compatibility.
- Drafts snapshot descriptions, tracked durations, quantities, rates and VAT. Linked time is reserved against duplicate billing, remains Billable, and cannot be edited or deleted until removed from the draft. Removing a line or deleting its draft releases the time.
- Per-line VAT offers 0%, 7% and 19%. There is no custom-rate entry field. Store the chosen numeric rate rather than a live reference, so supported rates can change later without rewriting saved invoices. A saved percentage outside the current choices remains visible as a saved rate and is preserved when editing other fields. An unfinished draft may leave VAT unset; this is distinct from 0% and leaves the final total undetermined.
- Choosing 0% requires a reason. The reason dropdown shows five common service cases with short explanations: “This is an export outside of the EU” (with service-specific help), EU/domestic reverse charge, small-business exemption and specific exemptions. Only specific exemptions need an additional explanation/legal-basis field in the usual flow. Older saved statutory-zero-rate or other reasons remain readable/editable without being offered on new lines. Do not select treatment from the client's country alone.
- The [2026 tax preview cannot confirm payments for invoices with a § 4 UStG exemption](accounting.md#vat-exempt-professional-services), including mixed invoices. Support remains deferred.
- Net amounts and VAT are calculated in integer minor units with half-up rounding per line. VAT is calculated on the rounded net line amount. Preserve exact tracked seconds until the quantity is edited. These draft calculations do not replace review of transaction-specific treatment before issuing.
- Invoicing covers professional services. Additional categories require separate bookkeeping and reporting rules.
- Bank CSV import, [expense matching and invoice receipts](accounting.md) are available for testing.

## Issuing and PDF export

Available for testing with fictional invoices for completed professional services. Keep the [development warning](../README.md) until the release checks are complete.

1. In Business profile → Billing, check the prefix, year, minimum digits, next number and optional logo. The default is `INV-YYYY-0001`. The workspace uses a single increasing counter across years, even after prefix or padding changes. Choose a starting value above numbers already used in other systems. [BMF guidance, section 14.5 paragraphs 10–11](https://amtliche-handbuecher.bundesfinanzministerium.de/usth/2024/A-Umsatzsteuergesetz/IV-Steuer-und-Vorsteuer/Paragraf-14/ae-14-5.html) permits alphanumeric series and gaps. Uniqueness matters. Other workspaces, previous billing tools and lost records cannot be checked automatically.
2. In Tracker, select unlinked, completed Billable entries for one client and currency and choose Create invoice. The unsaved draft opens with individual lines. Alternatively use the existing time picker for grouped lines. **Save draft** is optional. It reserves linked time, which Reports then labels **In draft invoice**. Removing a line and saving releases that time and keeps it Billable.
3. Choose **Review & issue** directly from a new invoice or an edited draft. Going back keeps the editor changes. Opening the preview or downloading the draft PDF leaves the saved draft, time links and next number unchanged. Review the full names and addresses, tax details, scope of service, quantities, rates, VAT, payment details, service dates and agreed reductions. The issue date is today in Berlin. Review the proposed service range from linked time and enter it for manual services. A single service period applies to the whole invoice. The due date starts from the business payment terms. Review fields last until you leave the review or issue the invoice. The Invoice language dropdown selects English or Deutsch independently of the interface.
4. Check the marked PDF and confirm issue. Freiberio rechecks the linked work, any saved draft version, reviewed details and counter. One revision-checked encrypted write records the issued snapshot and advances the number, marking the linked entries Billed. Issued invoices cannot be edited or deleted. If a response is lost, reload before retrying. No email is sent.
5. Download and retain the original issued PDF privately. The browser regenerates PDFs from the saved invoice, including localized labels, VAT notices, party details, logo and payment reference. The PDF itself is unencrypted and independent of the encrypted backup. Keep the actual file sent to the client. A later renderer may change layout or file metadata. Unsupported characters block preview and issuing. The embedded DejaVu Sans fonts and licence are in `public/fonts`.

The application checks common fields under [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html), [§ 14a UStG](https://www.gesetze-im-internet.de/ustg_1980/__14a.html) and [§ 31 UStDV](https://www.gesetze-im-internet.de/ustdv_1980/__31.html). Tax numbers get basic [format checks](https://www.elster.de/eportal/helpGlobal?themaGlobal=wo_ist_meine_steuernummer). Verify actual identities, registration, applicable rates, deadlines, eligibility and tax treatment separately. EU reverse charge requires both VAT IDs and the reverse-charge notice. The non-EU option assumes a qualifying business service under [§ 3a(2) UStG](https://www.gesetze-im-internet.de/ustg_1980/__3a.html). Small business and specific exemption notices are separate. Do not use for advance payments, self-billing, property-related special cases, goods or other unsupported arrangements.

**Format matters.** A plain PDF is a “sonstige Rechnung”. Confirm recipient consent for electronic PDF delivery and check any structured invoice requirement. For domestic B2B sales the general transition runs through 2026. The 2027 extension has a prior-year turnover threshold of EUR 800,000. Exceptions and public-sector rules need separate review. See the [BMF e-invoice FAQ](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html). This workflow does not produce XRechnung or ZUGFeRD, provide compliant long-term archiving or certify tax compliance.

Past due filters exclude settled invoices. Payment allocations reference the stable invoice ID. **More actions** supports a buyer street-address correction, cancellation or cancellation with a linked replacement draft. The original remains downloadable. A cancellation does not issue a bank refund. [Link eligible EUR debits](accounting.md#matching-a-customer-refund) to track the credit remaining on the original invoice. See [adjustments and their tax limitations](accounting.md#issued-documents-and-receipts).

## First-deployment requirement

Full PDF export is required before the first deployment. The implementation is available for testing. Check original, corrected and cancelled documents independently for numbering, recipient details, adjustments, VAT wording, currencies, payment instructions, multilingual content, embedded characters and pagination. Retain the actual PDFs used in the test. Check that they agree with the original snapshot after a settings change and encrypted restore.

## Next invoicing work

- [ ] Resume the [delivery backlog](development-backlog.md#reports-and-invoice-delivery) at F3 with preservation of the original PDF.
- [ ] Independently verify the effect of each [correction and refund case](accounting.md#what-changes-after-a-correction) on each VAT period. Provide a way to resolve the outstanding tax review independently of bank matching.
- [ ] Determine required structured e-invoice formats and test receipt, validation, retention and issue for the supported scenarios. Check what happens when PDF alone is unsuitable.
- [ ] Verify brought-forward balances, manual receipts, foreign purchases and mixed, partial or grouped foreign settlements before extending support.
- [ ] Include invoice-to-payment reconciliation, changed rates, adjustments and cross-year cases in the [full-year scenarios](tax-year-testing.md#profiles-to-cover).

### Recording invoice delivery

**F2 · Manual sends.** [Issue](#issuing-and-pdf-export) assigns a number and bills linked time. Issuing or downloading a PDF leaves **No send recorded**. A manual mark cannot establish receipt or opening.

1. After sending a document yourself, choose **Mark as sent** in [Invoices](../src/components/invoices.tsx) or open the document. Check the number, enter the date from issue through today in Berlin and optionally enter a recipient name or email address. Saving records the event locally and sends no email.
2. The list shows and filters the original invoice's send status. An invoice issued on 2 December and emailed externally on 3 December shows **Sent manually** with 3 December even after it becomes **Past due** or **Paid**. Open the invoice to record each numbered correction or cancellation separately. A replacement gets its own history once issued.
3. Use **Edit send record** to correct the date or recipient. For a mistaken mark, select **Marked as sent by mistake** and confirm **Clear sent status**. Earlier values remain in **Send history** on the document and in [backups](backups.md#invoice-send-history). An edit corrects a single mark. Separate resend attempts and provider events belong to F6.

The [form](../src/components/invoice-delivery.tsx) sends the last record ID it opened to [recordDelivery](../src/lib/vault/invoices.ts). If a save is interrupted, reload and check the document before retrying. [Delivery tests](../tests/unit/invoice-delivery.test.ts) cover stale edits and date limits. [Encrypted reload and restore](../tests/unit/invoice-issue.test.ts) and [browser checks](../tests/browser/invoice-browser.ts) cover retries and both languages.

Before automated sending, decide when to preserve the original [rendered PDF](../src/lib/invoice-pdf.ts) (F3) and how recipients can access one document within the [encryption boundary](encryption.md#what-the-server-can-see) (F4). The existing [account email setup](smtp.md) handles authentication.

### Email delivery events

**F5–F7 proposal.** Match each attempt to its [SES message ID](https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-contents.html). A delayed bounce from an earlier attempt must leave a successful resend intact. Test duplicate and out-of-order notifications with fictional recipients.

| [SES event](https://docs.aws.amazon.com/ses/latest/dg/monitor-sending-activity.html) | Proposed display | What it establishes |
| --- | --- | --- |
| `Send` | Sent | SES accepted the request. |
| `DeliveryDelay` | Delayed | A temporary problem interrupted delivery. |
| `Delivery` | Delivered | The recipient’s mail server accepted the message. Inbox placement remains unknown. |
| `Bounce` | Bounced | The server rejected the message permanently or retries ended. |

Keep open tracking off by default. [SES tracks an image request](https://docs.aws.amazon.com/ses/latest/dg/configure-custom-open-click-domains.html). [Mail clients can fetch images in the background](https://support.apple.com/en-euro/guide/mail/mlhlp1205/mac) or block them. Consider an explicit acknowledgement if the sender needs confirmation from the recipient.

## References

- [BMF: VAT conversion data](https://www.bundesfinanzministerium.de/Datenportal/Daten/offene-daten/steuern-zoelle/umsatzsteuer-umrechnungskurse/umsatzsteuer-umrechnungskurse.html)
- [UStG section 16(6): currency conversion](https://www.gesetze-im-internet.de/ustg_1980/__16.html)
- [UStG section 14: invoice requirements](https://www.gesetze-im-internet.de/ustg_1980/__14.html)
- [UStG section 12: VAT rates](https://www.gesetze-im-internet.de/ustg_1980/__12.html)
- [UStG section 3a: place of supply for services](https://www.gesetze-im-internet.de/ustg_1980/__3a.html)
- [UStG section 14a: additional invoice requirements](https://www.gesetze-im-internet.de/ustg_1980/__14a.html)
- [UStG section 4: exemptions](https://www.gesetze-im-internet.de/ustg_1980/__4.html)
- [UStG section 19: small-business exemption](https://www.gesetze-im-internet.de/ustg_1980/__19.html)
- [Release and security checks](development-backlog.md)

## Encryption and future bank imports

Statement matching runs in the unlocked browser. CAMT.053 imports and live bank connections remain future work. See the [privacy requirements for bank integrations](encryption.md#bank-statements-and-future-connections).
