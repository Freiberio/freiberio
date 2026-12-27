/**
 * @file Public DE-2026.3 calculator. The year registry and existing editor
 * imports share this interface. Keep internal posting helpers private to the
 * year. See docs/accounting.md#form-definitions-and-assumptions for sources
 * and assumptions behind the worksheet previews.
 */

export { conversionFees } from "./accounting/2026/currency";
export { assetOptions, assetSchedule } from "./accounting/2026/depreciation";
export { revision } from "./accounting/2026/eligibility";
export {
  cumulativeShares,
  nearBoundary,
  rentEuerYear,
  yearEndConversionFee,
} from "./accounting/2026/euer";
export { currentConfirmation, expensePreview } from "./accounting/2026/expenses";
export {
  businessTotals,
  collectedVatLine,
  vatTotals,
  type Field,
} from "./accounting/2026/forms";
export { directPreview, invoicePreview } from "./accounting/2026/income";
export { categoryChange, impact, inputVatApplies, isReverse } from "./accounting/2026/items";
export { suggestedExpenseVatDate } from "./accounting/2026/vat";
