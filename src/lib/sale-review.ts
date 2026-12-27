/**
 * @file Preview a saved payment before tax confirmation. Keep settlement
 * evidence independent of income and VAT valuations. vault/bank-tax-review.ts
 * checks the actual command, including the user's acknowledgement.
 */

import { invoicePreview, nearBoundary } from "./accounting";
import { requiresDailyVatRate, supportsSettlement } from "./accounting/2026/currency";
import { invoiceTiming, invoiceVatDate, matchesVatDate } from "./accounting/2026/sale-timing";
import type { BankTransaction } from "./bank";
import { suggestedSaleRates, type Rates, type Valuation } from "./exchange";
import {
  invoiceBalances,
  orderInstalments,
  type Conversion,
  type Ledger,
  type Payment,
  type SalesInvoice,
} from "./ledger";
import {
  checkSettlement,
  conversionTerms,
  type ConversionDraft,
} from "./payment-conversion";
import type { BankRequest } from "./vault/bank-commands";

type Details = { date: string; conversionDate: string; source: string };

/**
 * Check the proposed settlement before the drawer requests public rate data.
 * A saved fee is trusted here until the user opens the correction fields.
 */
export function reviewSettlement(
  row: BankTransaction,
  invoice: SalesInvoice,
  conversion: Conversion,
  details: Details,
  draft?: ConversionDraft,
) {
  const fx = draft ? conversionTerms(row, invoice, draft) : null;
  const terms = fx
    ? {
        fee: fx.unknown ? null : fx.fee,
        feeCurrency: fx.unit,
        rate: fx.rate,
        rateMethod: fx.method,
        source: fx.source,
      }
    : null;
  const correction =
    terms &&
    (terms.fee !== conversion.fee ||
      terms.rate !== conversion.rate ||
      terms.source !== conversion.source ||
      terms.rateMethod !== conversion.rateMethod)
      ? terms
      : undefined;
  const current = { ...conversion, source: details.source, ...(terms ?? {}) };
  const conversionDate = draft ? draft.date : details.conversionDate;
  const check = fx?.ready ? checkSettlement(row, invoice, fx) : undefined;
  const mismatch = !!check?.mismatch;
  const conflict = !!check?.conflict;
  const validFee =
    !fx || (fx.ready && !mismatch && !conflict && !!fx.source.trim());
  const validDates =
    !!details.date && !!current.source.trim() && conversionDate >= details.date;
  const pendingFee = current.fee === null;
  const vatApplies = invoice.status === "REGULAR";
  const supportedPair = supportsSettlement(invoice.currency, row.currencyCode);
  const foreignSettlement = supportedPair && invoice.currency !== "EUR";
  const dailyVat = foreignSettlement && requiresDailyVatRate(invoice.currency);
  const canValue = supportedPair && (!foreignSettlement || vatApplies) &&
    !pendingFee && validFee && validDates;
  const suggest = foreignSettlement && canValue;
  return {
    row,
    invoice,
    conversion,
    details,
    fx,
    current,
    correction,
    conversionDate,
    conflict,
    mismatch,
    validFee,
    validDates,
    pendingFee,
    supportedPair,
    foreignSettlement,
    dailyVat,
    vatApplies,
    canValue,
    suggest,
  };
}

type ReviewInput = {
  selectedDate: Conversion["vatDate"];
  entered: Valuation[];
  oneOff: boolean;
  reviewed: boolean;
};

/**
 * Preview the proposed instalment in payment order. Suggestions can contribute
 * to confirmation, but only explicit choices belong in a draft save.
 */
export function saleReview(
  ledger: Ledger,
  payment: Payment,
  settlement: ReturnType<typeof reviewSettlement>,
  rates: Rates,
  { selectedDate, entered, oneOff, reviewed }: ReviewInput,
) {
  const {
    row,
    invoice,
    conversion,
    details,
    current,
    correction,
    conversionDate,
    pendingFee,
    supportedPair,
    foreignSettlement,
    canValue,
    suggest,
  } = settlement;
  const timing = invoiceTiming(invoice);
  // A correction to settlement evidence must not assign a tax date to a
  // sale that cannot be reported here. Retain any historical date as saved.
  const vatDate = supportedPair
    ? invoiceVatDate(timing, invoice.serviceDate, details.date, selectedDate)
    : conversion.vatDate;
  const suggestions = suggest && vatDate
    ? suggestedSaleRates(
        invoice.currency,
        settlement.dailyVat ? {} : rates,
        vatDate,
        details.date,
        conversionDate,
        current.rate,
        current.source,
      )
    : [];
  // Suggestions never overwrite entered values or dirty an untouched form.
  const explicit = pendingFee
    ? conversion.valuations.filter(
        (valuation) => valuation.purpose !== "income",
      )
    : entered;
  const valuations = [
    ...explicit,
    ...suggestions.filter(
      (suggestion) =>
        !explicit.some((valuation) => valuation.purpose === suggestion.purpose),
    ),
  ];
  const boundary =
    foreignSettlement &&
    settlement.vatApplies &&
    (nearBoundary(details.date) || nearBoundary(conversionDate));
  const nonRecurring = boundary && oneOff ? true : undefined;

  // The proposed date can move this payment across an earlier instalment.
  const ordered =
    details.date === payment.date
      ? ledger
      : orderInstalments(ledger, new Set([invoice.id]), {
          id: payment.id,
          date: details.date,
        });
  // Show the calculation before acknowledgement. Saving still requires
  // explicit review and the ledger checks the actual acknowledgement.
  const preview = invoicePreview(
    invoice,
    { ...payment, date: details.date },
    {
      ...current,
      date: conversionDate,
      vatDate,
      valuations,
      oneOff: nonRecurring,
      fxReviewed: foreignSettlement,
    },
    row.currencyCode,
    invoiceBalances(ordered).before(payment.id),
  );
  const eligible = canValue && !preview.reason && (!foreignSettlement || reviewed);
  const edits =
    !!nonRecurring !== !!conversion.oneOff ||
    !!correction ||
    (timing === "manual" && selectedDate !== conversion.vatDate) ||
    JSON.stringify(explicit) !== JSON.stringify(conversion.valuations) ||
    details.date !== payment.date ||
    conversionDate !== conversion.date ||
    details.source !== conversion.source;
  const changed = edits || reviewed !== !!conversion.fxReviewed;
  // A legacy decision can be pending without the user having edited the form.
  // Offer confirmation immediately, but never dirty the drawer just by opening it.
  const preserved = supportedPair && conversion.confirmed && !changed && timing !== "mixed" &&
    (timing !== "receipt" && timing !== "service" ||
      (!!vatDate && matchesVatDate(conversion, vatDate)));

  function command(
    confirmed: boolean,
    acknowledgeCashVat = false,
  ): Extract<BankRequest, { action: "reviewSale" }> {
    return {
      action: "reviewSale",
      ...(confirmed && timing === "receipt" && acknowledgeCashVat ? { acknowledgeCashVat: true } : {}),
      payment: { ...details, conversionDate },
      correction,
      oneOff: nonRecurring,
      revision: ledger.revision,
      id: conversion.id,
      ...(foreignSettlement ? { fxReviewed: reviewed } : {}),
      confirmed,
      vatDate,
      valuations: confirmed ? valuations : explicit,
    };
  }

  return {
    timing,
    vatDate,
    suggestions,
    explicit,
    valuations,
    boundary,
    preview,
    eligible,
    edits,
    changed,
    preserved,
    command,
  };
}
