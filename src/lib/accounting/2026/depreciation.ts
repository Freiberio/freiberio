/**
 * @file Asset choices and annual schedules for DE-2026.2. The acquisition
 * month and immediate deduction methods belong to this release. See
 * docs/accounting.md#assets-and-remaining-review-cases.
 */

import type { Asset, ExpenseDraft, Expense, Item } from "../../ledger";
import { ratio } from "../calculations/rounding";
import { supported } from "./eligibility";
import { impact, isReverse } from "./items";
import { category2026, rules2026 as rules } from "./rules";

/**
 * Return the choices and thresholds for asset categories. Return null for ordinary
 * postings and categories requiring separate review. Eligibility still depends on the
 * item's circumstances.
 */
export function assetOptions(item: Item, expense: Expense) {
  const assetCategory = category2026[item.category];
  if (typeof assetCategory === "number" || assetCategory === "review")
    return null;
  const it =
    assetCategory === "it" ||
    assetCategory === "peripheral" ||
    assetCategory === "software";
  // 2026, § 6(2) EStG. The thresholds use net acquisition value, while
  // the schedule below uses cost. Category eligibility is a product
  // assumption documented in docs/accounting.md.
  const { net } = impact(item, expense.status);
  return {
    it,
    life: rules.life[assetCategory],
    register: net > rules.register,
    gwg:
      assetCategory !== "software" &&
      assetCategory !== "peripheral" &&
      net <= rules.gwg,
    standalone: assetCategory !== "peripheral",
  };
}

/**
 * Calculate annual depreciation and residual balances from the acquisition date.
 * @param cost - Depreciable basis in minor units after the input VAT calculation.
 */
export function assetSchedule(asset: Asset, cost: number) {
  if (
    asset.method === "review" ||
    asset.years < 1 ||
    asset.years > 100 ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(asset.date)
  )
    return [];
  const year = Number(asset.date.slice(0, 4));
  if (asset.method !== "linear") return [{ year, amount: cost, remaining: 0 }];
  const firstMonth = Number(asset.date.slice(5, 7));
  let remaining = cost;
  const result = [];
  // 2026, § 7(1) EStG. Include the acquisition month. Rounding cumulative
  // depreciation keeps the final instalment equal to the remaining cost.
  for (
    let yearOffset = 0;
    yearOffset <= asset.years && remaining > 0;
    yearOffset++
  ) {
    const months = Math.min(
      12 * (yearOffset + 1) - firstMonth + 1,
      asset.years * 12,
    );
    const balance = cost - ratio(cost, months, asset.years * 12);
    result.push({
      year: year + yearOffset,
      amount: remaining - balance,
      remaining: balance,
    });
    remaining = balance;
  }
  return result;
}

/**
 * Only the acquisition-year amount enters this preview. A missing or
 * ineligible asset blocks the bill, while ordinary purchases follow cash timing.
 * @returns A dated deduction, "review" for a blocked asset or null for a non-asset.
 */
export function assetDeduction(
  { expense, assets }: ExpenseDraft,
  item: Item,
  cost: number,
) {
  const options = assetOptions(item, expense);
  if (!options) return null;
  const asset = assets.find((candidate) => candidate.itemId === item.id);
  if (
    !asset ||
    !asset.name.trim() ||
    !supported(asset.date) ||
    asset.method === "review" ||
    item.business !== 10000 ||
    isReverse(item.vat) ||
    (asset.method === "gwg" && (!options.gwg || !asset.standalone)) ||
    (asset.method === "it" && !options.it) ||
    (asset.method === "linear" &&
      (!asset.years || (asset.years !== options.life && !asset.basis?.trim())))
  )
    return "review";

  const software = category2026[item.category] === "software";
  return {
    line: asset.method === "gwg" ? 37 : software ? 33 : 34,
    amount: assetSchedule(asset, cost)[0]?.amount ?? 0,
    date: asset.date,
  } as const;
}
