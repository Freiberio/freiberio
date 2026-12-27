/**
 * @file Scope and review reasons shared by the DE-2026.4 previews. Check
 * dates against this release even if other years are registered. Rent has
 * a separate recognition-year check in euer.ts.
 */

import type { Message } from "../../i18n";
import { covers } from "../../tax-rules";
import type { Field } from "./forms";
import { rules2026 as rules } from "./rules";

export const revision = rules.id;
export const supported = (date: string) => covers(rules, date);

export const unknownYear = "No verified rules for this tax year.";
export const checkTreatment = "Check the tax treatment.";
export const yearEndReview = "Review the year-end allocation for recurring payments.";
export const unsupportedCurrency =
  "Automatic reporting is unavailable for this currency or transaction. Record it here and report it separately.";
export const unsupportedSettlement =
  "Payment matched. Freiberio can’t include this currency combination in tax totals. Report the sale separately.";
export const unsupportedSale =
  "Automatic GBP reporting requires one VAT treatment on a regular VAT invoice settled in EUR.";

/** A blocked receipt or classification contributes nothing, even after valid lines. */
export function hold(reason: Message) {
  return { entries: [] as Field[], reason };
}
