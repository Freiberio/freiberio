/**
 * @file Shared Freiberio logo. Account and unlock screens use the plain mark.
 * Sign-in and the sidebar keep the guarded Home link.
 */

"use client";

import { WorkspaceLink } from "./navigation";
import { useLanguage } from "./language-provider";

/** CSS selects the asset before hydration using the saved or system theme. */
export function BrandLogo() {
  return <span className="brand-logo" role="img" aria-label="Freiberio" />;
}

export function Brand() {
  const { t } = useLanguage();
  return (
    <WorkspaceLink
      href="/"
      className="brand"
      aria-label={`Freiberio · ${t("Home")}`}
    >
      <BrandLogo />
    </WorkspaceLink>
  );
}
