/**
 * @file Stable entry point for the editors and Taxes. Editors import the
 * 2026 previews directly. Reports choose a registered calculator for the
 * requested year. See docs/architecture.md#accounting-calculations.
 */

export * from "./accounting-2026";
export {
  calculatorFor,
  calculatorForRevision,
  supported,
} from "./accounting/calculators";
export {
  inVatPeriod,
  summary,
  type TaxReview,
  type TaxSource,
} from "./accounting/reporting";
