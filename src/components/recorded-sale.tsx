/**
 * @file Review the dates, fees and valuations of a saved invoice payment.
 * Fetch public rate suggestions only when src/lib/sale-review.ts requests them.
 */

"use client";

import { taxSettingsOn } from "@/lib/profile-history";
import { useState, useId } from "react";
import { nearBoundary } from "@/lib/accounting";
import {
  draftOf,
  type Finance,
  type ExpenseDraft,
  type SalesInvoice,
  type Conversion,
} from "@/lib/ledger";
import {
  BankRate,
  ConversionFields,
  ConversionBreakdown,
} from "./payment-conversion";
import { ExternalDetails } from "./income-fields";
import { type BankTransaction } from "@/lib/bank";
import { useLanguage } from "./language-provider";
import { CashVatAcknowledgement, DailyVatDate, SaleVatPeriod } from "./sale-vat";
import { VatPeriodField } from "./vat-period-field";
import { useUnsavedChanges } from "./navigation";
import { DrawerActions } from "./dialog";
import { BankFacts } from "./bank-split";
import { PreviewActions } from "./preview-actions";
import {
  PostingEstimate,
  YearEndCheck,
  Valuations,
  useVatRates,
  reviewMessage,
  type Actions,
} from "./finance-controls";
import { conversionDraft } from "@/lib/payment-conversion";
import { reviewSettlement, saleReview } from "@/lib/sale-review";

type Props = { data: Finance; row: BankTransaction; actions: Actions };

/**
 * Review one saved receipt's dates, fees and valuations. Show the proposed posting
 * before requesting an explicit acknowledgement.
 */
export function RecordedSale({
  data,
  row,
  actions,
  invoice,
  conversion,
  unlink,
  edit,
}: {
  invoice: SalesInvoice;
  conversion: Conversion;
  unlink: () => void;
  edit: (draft: ExpenseDraft) => void;
} & Props) {
  const { t, formatDay, formatRate, formatCurrency } = useLanguage();
  const ledger = data.ledger;
  const formId = useId();
  const payment = ledger.payments.find(
    (candidate) => candidate.id === conversion.paymentId,
  )!;
  const fee = ledger.expenses.find(
    (expense) => expense.id === conversion.feeExpense,
  );
  const cross = invoice.currency !== row.currencyCode;
  const [details, setDetails] = useState({
    date: payment.date,
    conversionDate: conversion.date,
    source: conversion.source,
  });
  const editableFee =
    cross &&
    !conversion.confirmed &&
    !fee &&
    !row.fee?.amount &&
    !ledger.classifications.some((item) => item.conversionId === conversion.id);
  const [editing, editFee] = useState(conversion.fee === null);
  const [draft, setDraft] = useState<ReturnType<typeof conversionDraft>>(
    () => ({
      ...conversionDraft(row),
      date: conversion.date,
      feeChoice: conversion.fee === null ? "unknown" : "none",
      manual: conversion.rateMethod === "manual" || !conversion.rateMethod,
      rate: conversion.rate,
      source: conversion.source,
    }),
  );
  const [acknowledged, setAcknowledged] = useState(false);
  const [reviewed, setReviewed] = useState(!!conversion.fxReviewed);
  const [oneOff, setOneOff] = useState(!!conversion.oneOff);
  const [selectedDate, setDate] = useState(conversion.vatDate);
  const [entered, setRates] = useState(conversion.valuations);

  const settlement = reviewSettlement(
    row,
    invoice,
    conversion,
    details,
    editing ? draft : undefined,
  );
  const {
    fx,
    current,
    conversionDate,
    conflict,
    mismatch,
    validFee,
    validDates,
    pendingFee,
    supportedPair,
    foreignSettlement,
    dailyVat,
    canValue,
    suggest,
  } = settlement;
  const rates = useVatRates(suggest && !dailyVat ? invoice.currency : null);
  const {
    timing,
    vatDate,
    suggestions,
    explicit,
    valuations,
    boundary,
    preview,
    eligible: validSale,
    edits,
    changed,
    preserved,
    command,
  } = saleReview(ledger, payment, settlement, rates, {
    selectedDate,
    entered,
    oneOff,
    reviewed,
  });
  const needsAcknowledgement =
    timing === "receipt" && !ledger.cashVatAcknowledged && !preserved;
  const eligible = validSale && (!needsAcknowledgement || acknowledged);
  // A historical confirmation can now be out of scope. Closing the drawer
  // should leave that evidence untouched until the user edits the payment.
  const savedPayment =
    !edits && (!supportedPair ||
      (!conversion.confirmed && !actions.skip && (foreignSettlement || pendingFee)));
  useUnsavedChanges(changed && !actions.busy, t("Discard unsaved changes?"));

  function changeDetail(patch: Partial<typeof details>) {
    setDetails({ ...details, ...patch });
    if (patch.date || patch.conversionDate) setOneOff(false);
    setReviewed(false);
  }

  function changeVatDate(day: string) {
    setDate(day);
    setReviewed(false);
  }

  const save = (confirmed: boolean) => actions.save(command(confirmed, acknowledged));

  return (
    <form
      id={formId}
      className="finance-item"
      onSubmit={(ev) => {
        ev.preventDefault();
        const submit = (ev.nativeEvent as SubmitEvent).submitter;
        const confirm =
          submit instanceof HTMLButtonElement && submit.value === "confirm";
        if (
          actions.busy ||
          !validDates ||
          !validFee ||
          preserved ||
          (savedPayment && !confirm) ||
          (confirm && !eligible)
        )
          return;
        void save(confirm);
      }}
    >
      <section className="payment-amounts finance-info">
        <div className="finance-total">
          <strong>{t("Payment recorded")}</strong>
          <span>{formatDay(details.date || payment.date)}</span>
        </div>
        <div className="finance-total">
          <span>
            {invoice.number} · {invoice.client}
          </span>
          <strong>{formatRate(payment.amount, invoice.currency)}</strong>
        </div>
        {cross && (
          <div className="finance-total">
            <span>
              {t("Amount received")} · {row.account}
            </span>
            <strong>{formatRate(row.amountMinor, row.currencyCode)}</strong>
          </div>
        )}
        {(cross || fee) && !editing && (
          <div className="finance-total">
            <span>{t("Conversion fee")}</span>
            <span className="payment-fee">
              {fee ? formatRate(fee.total, fee.currency) : t("No separate fee")}
              {fee && (
                <button
                  type="button"
                  className="expense-link"
                  disabled={changed || actions.busy}
                  onClick={() => edit(draftOf(ledger, fee))}
                >
                  {t(fee.confirmed ? "Edit expense" : "Review fee")}
                </button>
              )}
              {editableFee && (
                <button
                  type="button"
                  className="expense-link"
                  onClick={() => {
                    setDraft({
                      ...draft,
                      date: details.conversionDate,
                      source: details.source,
                    });
                    editFee(true);
                    setReviewed(false);
                  }}
                >
                  {t("Change fee")}
                </button>
              )}
            </span>
          </div>
        )}
      </section>
      {fee && changed && (
        <small>{t("Save the sale before editing the separate fee.")}</small>
      )}
      <details className="finance-advanced payment-details">
        <summary>{t("Payment details")}</summary>
        {cross && (
          <div className="finance-info">
            <BankFacts row={row} />
            <small>
              {t("Amount received")} · {formatDay(row.date)} ·{" "}
              {formatRate(row.amountMinor, row.currencyCode)}
            </small>
          </div>
        )}
        {cross && <small>{t("If you received the money in another account first, use that date here.")}</small>}
        {invoice.external && (
          <ExternalDetails invoice={invoice.external} data={data} />
        )}
        <div className="finance-grid">
          <label>
            {t(cross ? "Original payment received" : "Payment date")}
            <input
              type="date"
              required
              value={details.date}
              onChange={(ev) =>
                changeDetail({
                  date: ev.target.value,
                  ...(!cross && !fee
                    ? { conversionDate: ev.target.value }
                    : {}),
                })
              }
            />
          </label>
          {cross && !editing && (
            <label>
              {t("Conversion date")}
              <input
                type="date"
                required
                disabled={!!fee}
                min={details.date}
                value={details.conversionDate}
                onChange={(ev) =>
                  changeDetail({ conversionDate: ev.target.value })
                }
              />
            </label>
          )}
        </div>
        {cross && !editing && (
          <div className="payment-conversion">
            <BankRate
              rate={conversion.rate}
              method={conversion.rateMethod}
              from={invoice.currency}
              to={row.currencyCode}
            />
            {conversion.rateMethod === "calculated" ||
            conversion.rateMethod === "statement" ? (
              <small>
                {t("Rate source")} ·{" "}
                {conversion.rateMethod === "calculated"
                  ? t("Invoice and bank transaction")
                  : details.source}
              </small>
            ) : (
              <label>
                {t("Rate source")}
                <input
                  maxLength={250}
                  required
                  value={details.source}
                  onChange={(ev) => changeDetail({ source: ev.target.value })}
                />
              </label>
            )}
          </div>
        )}
        {fee && (
          <small>
            {t(
              "Reverse the bank conversion to change this fee or its payment.",
            )}
          </small>
        )}
      </details>
      {fx && (
        <>
          <ConversionFields
            row={row}
            invoice={invoice}
            paymentDate={details.date}
            draft={draft}
            terms={fx}
            mismatch={mismatch}
            change={(value) => {
              if (value.date !== draft.date) setOneOff(false);
              setDraft(value);
              setReviewed(false);
            }}
          />
          {conversion.fee !== null && (
            <button
              type="button"
              className="expense-link"
              onClick={() => {
                editFee(false);
                setReviewed(false);
              }}
            >
              {t("Cancel fee change")}
            </button>
          )}
          {conflict && (
            <small className="posting-warning">
              {t(
                "The invoice or fee conflicts with the original statement. Check the invoice, fee currency and amount.",
              )}
            </small>
          )}
          {mismatch && fx.method === "manual" && (
            <small className="posting-warning">
              {t("The net payment must equal the bank credit.")}
            </small>
          )}
        </>
      )}
      {!validDates && (
        <small className="posting-warning">
          {t("Enter the source and a conversion date on or after payment.")}
        </small>
      )}
      {canValue && (
        <>
          {(timing === "receipt" || timing === "service") && (
            <SaleVatPeriod data={data} date={vatDate} service={timing === "service"} previous={conversion.vatDate} />
          )}
          {timing === "manual" && dailyVat && (
            <DailyVatDate
              data={data}
              service={invoice.serviceDate}
              receipt={details.date}
              value={vatDate}
              change={changeVatDate}
            />
          )}
          {timing === "manual" && !dailyVat && (
            <div className="finance-stack">
              <small>
                {t("Service completed on {date}", {
                  date: formatDay(invoice.serviceDate),
                })}
              </small>
              <VatPeriodField
                settings={data}
                value={vatDate}
                original={conversion.vatDate}
                suggestion={invoice.serviceDate}
                reference={invoice.serviceDate}
                payment={details.date}
                source="invoice"
                showMonth={foreignSettlement}
                onChange={changeVatDate}
              />
            </div>
          )}
          <Valuations
            currency={invoice.currency}
            date={details.date}
            vatDate={vatDate ?? invoice.serviceDate}
            required={foreignSettlement}
            review={suggest ? { rates, suggestions, dailyVat } : undefined}
            values={explicit}
            set={(valuations) => {
              setRates(valuations);
              setReviewed(false);
            }}
            amount={invoice.total}
            vatAmount={invoice.lines.reduce((sum, line) => sum + line.net, 0)}
          />
        </>
      )}
      {cross && validFee && validDates && current.fee !== null && (
        <ConversionBreakdown
          payment={payment}
          currency={row.currencyCode}
          rate={current.rate}
          fee={current.fee}
          unit={current.feeCurrency}
          income={foreignSettlement ? valuations.find(
            (valuation) =>
              valuation.purpose === "income" &&
              valuation.date === details.date,
          ) : undefined}
        />
      )}
      {canValue && (
        <>
          {boundary && (
            <YearEndCheck
              date={nearBoundary(details.date) ? details.date : conversionDate}
              paymentDate={details.date}
              checked={oneOff}
              onChange={(value) => {
                setOneOff(value);
                setReviewed(false);
              }}
            />
          )}
          {suggest && !preview.reason && (
            <section className="review-check conversion-check">
              <strong>{t("Check the conversion")}</strong>
              <p id={formId + "-conversion"}>
                {t(
                  "The client paid {paid}. Your bank shows {received}. Check the VAT period and both valuations above.",
                  {
                    paid: formatRate(payment.amount, invoice.currency),
                    received: formatRate(row.amountMinor, row.currencyCode),
                  },
                )}
              </p>
              {preview.entries.some((entry) => entry.difference) && (
                <p>
                  {t("Check the exchange gain or loss in the breakdown too.")}
                </p>
              )}
              <label className="inline-check">
                <input
                  type="checkbox"
                  checked={reviewed}
                  aria-describedby={formId + "-conversion"}
                  onChange={(ev) => setReviewed(ev.target.checked)}
                />
                {t(
                  "I’ve checked the figures. This conversion covers only invoice {number}.",
                  {
                    number: invoice.number,
                  },
                )}
              </label>
            </section>
          )}
          {needsAcknowledgement && !preview.reason && (
            <CashVatAcknowledgement checked={acknowledged} change={setAcknowledged} />
          )}
          <PostingEstimate
            entries={preview.entries}
            frequency={
              taxSettingsOn(data, vatDate || invoice.serviceDate).vatFrequency
            }
          />
        </>
      )}
      {validFee &&
        validDates &&
        preview.reason &&
        !(
          boundary &&
          preview.reason ===
            "Check whether this invoice payment was due on a regular schedule."
        ) && (
          <p className="posting-warning">{t(reviewMessage(preview.reason))}</p>
        )}
      <button
        type="button"
        className="expense-link"
        disabled={actions.busy}
        onClick={unlink}
        aria-label={
          t("Unlink payment") +
          " · " +
          formatCurrency(payment.amount, payment.currency)
        }
      >
        {t("Unlink payment")}
      </button>
      <DrawerActions>
        {savedPayment ? (
          <>
            <button
              type="button"
              className={pendingFee || !supportedPair ? "button primary" : "button secondary"}
              disabled={actions.busy}
              onClick={actions.close}
            >
              {t(pendingFee || !supportedPair ? "Done" : "Finish later")}
            </button>
            {canValue && !preview.reason && (
              <button
                type="button"
                className="button primary"
                disabled={actions.busy || !eligible}
                onClick={() => void save(true)}
              >
                {t("Complete tax review")}
              </button>
            )}
          </>
        ) : (
          <PreviewActions
            actions={actions}
            form={formId}
            disabled={actions.busy || !validDates || !validFee}
            eligible={eligible}
            confirmLabel={foreignSettlement ? t("Complete tax review") : undefined}
            confirmed={preserved}
            advancesBatch={!!actions.skip}
            unchanged={!changed}
            cancel={t("Cancel")}
            warning={
              changed && conversion.confirmed && supportedPair
                ? t(
                    "Saving without confirmation removes the previous entry from the tax preview.",
                  )
                : undefined
            }
            reopen={{
              id: conversion.id,
              kind: "sale",
              revision: ledger.revision,
              effect: t(
                "This removes the sale from the tax preview until you confirm it again. The invoice stays linked.",
              ),
            }}
          />
        )}
      </DrawerActions>
    </form>
  );
}
