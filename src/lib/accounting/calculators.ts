/**
 * @file Resolve an accounting engine from a dated release in tax-rules.ts.
 * Editors can still record unsupported dates. Previews hold those records for
 * review. Register a separately tested engine for each release.
 */

import * as calculator2026 from "../accounting-2026";
import { previousDirectPreview, previousInvoicePreview, timedInvoicePreview } from "./2026/income";
import { rulesForDate, rulesForYear } from "../tax-rules";

/**
 * Whether the registry covers the event date. Eligibility of a particular posting
 * still depends on the calculator.
 */
export const supported = (date: string) => !!rulesForDate(date);

// Only validation of a saved decision uses the previous eligibility rules.
// Reports always run the active preview, including its legacy review checks.
const revision3 = {
  ...calculator2026,
  revision: "DE-2026.3",
  invoicePreview: timedInvoicePreview,
} as const;

const revision2 = {
  ...calculator2026,
  revision: "DE-2026.2",
  directPreview: previousDirectPreview,
  invoicePreview: previousInvoicePreview,
} as const;

const calculators = [calculator2026, revision3, revision2] as const;

/**
 * Select the engine that understands a saved rule ID. Unknown revisions have no
 * implicit fallback.
 */
export function calculatorForRevision(id: string | undefined) {
  return calculators.find((calculator) => calculator.revision === id);
}

/**
 * Resolve a worksheet engine by year, returning undefined for years without a
 * registered calculator.
 */
export function calculatorFor(year: number) {
  return calculatorForRevision(rulesForYear(year)?.id);
}
