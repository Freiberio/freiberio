/**
 * @file DE-2026.3 worksheet entries and totals. Previews choose a line or VAT
 * treatment and date. The collector resolves lines and field numbers in rules.ts.
 * After summary groups the entries, taxOverview requests totals for each form.
 * See docs/accounting.md#form-definitions-and-assumptions.
 */

import { rules2026 as rules, vatLines } from "./rules";

export const collectedVatLine = 17;

/**
 * One dated contribution in euro cents. The printed line and electronic field number
 * have meaning only within their form.
 */
export type Field = {
  form: "EÜR" | "UStVA" | "USt 2 A";
  line: number;
  field: number;
  amount: number;
  date: string;
  difference?: boolean;
};

/**
 * A 2026 posting carries both its printed form line and its Kennzahl. Emit both VAT
 * forms from the same amount so summary() can filter the advance period without
 * dropping the amount from the annual return.
 */
export function collector() {
  const entries: Field[] = [];
  function euer(line: keyof typeof rules.euer, amount: number, date: string) {
    const field = rules.euer[line];
    if (!field) throw new Error("Check the tax treatment.");
    if (amount) entries.push({ form: "EÜR", line, field, amount, date });
  }
  function vat(key: keyof typeof rules.vat, amount: number, date: string) {
    const [advanceField, annualField] = rules.vat[key];
    const [advance, annual] = vatLines[key];
    if (amount)
      entries.push(
        { form: "UStVA", line: advance, field: advanceField, amount, date },
        { form: "USt 2 A", line: annual, field: annualField, amount, date },
      );
  }
  return { entries, euer, vat };
}

/**
 * Sum only profit-relevant EÜR lines. Return null if no such line was posted,
 * distinguishing no entries from a zero result.
 */
export function businessTotals(entries: Field[]) {
  // Withdrawals and owner contributions appear on the form but never affect profit.
  let income = 0,
    expenses = 0,
    posted = false;
  for (const { line, amount } of entries) {
    if ([12, 15, 16, collectedVatLine, 18].includes(line)) income += amount;
    else if (line >= 29 && line <= 71) expenses += amount;
    else continue;
    posted = true;
  }
  return posted ? { income, expenses, profit: income - expenses } : null;
}

/**
 * Estimate VAT from already grouped fields for one form. Supplying individual
 * contributions would lose repeated fields.
 * @param column - Zero selects UStVA codes and one selects annual USt 2 A codes.
 */
export function vatTotals(entries: Field[], column: 0 | 1) {
  if (!entries.length) return null;
  const amount = (key: keyof typeof rules.vat) =>
    entries.find((f) => f.field === rules.vat[key][column])?.amount ?? 0;
  // Only the two taxable sales bases are used to derive output VAT. ELSTER
  // takes whole euros per accumulated base. Keep the underlying cents for detail.
  const sales =
    Math.trunc(amount("standard") / 100) * (rules.standard / 100) +
    Math.trunc(amount("reduced") / 100) * (rules.reduced / 100);
  const reverse = amount("euTax") + amount("otherTax");
  const input = amount("input") + amount("reverseInput");
  return { sales, reverse, input, net: sales + reverse - input };
}
