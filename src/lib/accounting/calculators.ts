/**
 * @file Resolve an accounting engine from a dated release in tax-rules.ts.
 * Editors can still record unsupported dates. Previews hold those records for
 * review. Register a separately tested engine for each release.
 */

import * as calculator2026 from "../accounting-2026";
import { invoicePreviewFor, previousDirectPreview } from "./2026/income";
import { rulesForDate, rulesForYear } from "../tax-rules";

/**
 * Whether the registry covers the event date. Eligibility of a particular posting
 * still depends on the calculator.
 */
export const supported = (date: string) => !!rulesForDate(date);

// Only validation of a saved decision uses the previous eligibility rules.
// Reports always run the active preview, including its legacy review checks.
const previous = ["DE-2026.2", "DE-2026.3", "DE-2026.4"] as const;
const calculators = [
  calculator2026,
  ...previous.map((revision) => ({
    ...calculator2026,
    revision,
    directPreview: revision === "DE-2026.2" ? previousDirectPreview : calculator2026.directPreview,
    invoicePreview: invoicePreviewFor(revision),
  })),
];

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
