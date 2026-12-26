/**
 * @file The business profile as shown in the editor. The form and the
 * local conflict check must agree on defaults, rates and section boundaries.
 * Resolve effective dates with profileOn before building a draft.
 */

import { rateInput } from "./billing";
import { emptyBusinessProfile, profileFieldNames } from "./billing-validation";
import { defaultNumbering } from "./invoice-number";
import type { ProfileSection } from "./routes";
import type { BusinessProfile } from "./types";

export type ProfileDraft = Omit<
  BusinessProfile,
  "defaultHourlyRateMinor" | "paymentTermsDays"
> & {
  countryCode: "DE";
  defaultHourlyRate: string;
  paymentTermsDays: string;
};

export function toDraft(profile: BusinessProfile | null): ProfileDraft {
  const { defaultHourlyRateMinor, ...values } = profile ?? emptyBusinessProfile;
  return {
    ...values,
    numbering: values.numbering ?? defaultNumbering,
    logo: values.logo ?? "",
    countryCode: "DE",
    defaultHourlyRate: rateInput(defaultHourlyRateMinor, values.currencyCode),
    paymentTermsDays: String(values.paymentTermsDays),
  };
}

/** Only fields owned by the selected section cross the local save boundary. */
export function sectionValues(
  draft: ProfileDraft,
  section: ProfileSection,
): Partial<ProfileDraft> {
  return Object.fromEntries(
    profileFieldNames(section).map((key) => [key, draft[key]]),
  );
}
