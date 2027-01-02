/**
 * @file Preserve the final PDF of each numbered document. client.ts stages it
 * after invoice validation and commits its object with the encrypted workspace.
 * See docs/invoicing-roadmap.md for the distinction between previews and originals.
 */

import { currencySchema } from "../billing-validation";
import { originalFiles, type WorkspaceBackup } from "../workspace-backup";
import type { VaultEnvelope } from "./format";
import { originalFilesFit, upload } from "./receipts";
import { invalid } from "./workspace";

/**
 * Render only from the rebuilt, approved records on the private candidate.
 * The same invoice can have several numbered corrections and a cancellation.
 * Return the pending upload only after its ciphertext has been read back.
 */
export async function stageInvoicePdf(
  backup: WorkspaceBackup,
  number: string,
  key: CryptoKey,
  envelope: VaultEnvelope,
  signal: AbortSignal,
) {
  const adjustment = backup.ledger?.adjustments?.find((item) => item.number === number);
  const invoice = backup.invoices.find((item) =>
    adjustment ? item.id === adjustment.originalId : item.issued?.number === number,
  );
  if (!invoice?.issued || backup.invoicePdfs?.some((pdf) => pdf.number === number))
    invalid("The invoice details changed. Reload and review them again.", 409);

  const { renderInvoice } = await import("../invoice-pdf");
  signal.throwIfAborted();
  const bytes = await renderInvoice(
    { ...invoice, currencyCode: currencySchema.parse(invoice.currencyCode) },
    invoice.issued,
    false,
    undefined,
    adjustment,
  );
  signal.throwIfAborted();
  if (!originalFilesFit([...originalFiles(backup), { size: bytes.length }]))
    invalid("There is not enough private storage for the original invoice PDF.");
  const file = await upload(key, envelope, number + ".pdf", new Uint8Array(bytes), signal);
  const original = { invoiceId: invoice.id, number, file };
  (backup.invoicePdfs ??= []).push(original);
  return original;
}

/**
 * A restore may re-encrypt an original under a different key and object ID.
 * The logical file, document link and exact content must survive that change.
 */
export function checkInvoicePdfHistory(current: WorkspaceBackup, restored: WorkspaceBackup) {
  const byNumber = new Map(restored.invoicePdfs?.map((pdf) => [pdf.number, pdf]));
  for (const pdf of current.invoicePdfs ?? []) {
    const other = byNumber.get(pdf.number);
    if (
      !other ||
      other.invoiceId !== pdf.invoiceId ||
      other.file.id !== pdf.file.id ||
      other.file.digest !== pdf.file.digest ||
      other.file.size !== pdf.file.size
    )
      invalid("This restore would change or remove an original invoice PDF.");
  }
}
