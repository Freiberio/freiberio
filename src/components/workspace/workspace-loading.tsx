/**
 * @file Shared status for the vault check and the first workspace read.
 * The caller controls when it disappears, even mid-animation.
 */

import { useLanguage } from "../language-provider";

export function WorkspaceLoading() {
  const { t } = useLanguage();
  return (
    <p className="workspace-loading" role="status">
      <svg aria-hidden="true" width="22" height="22" fill="currentColor">
        <rect x="2" y="4" width="4" height="14" rx="2" />
        <rect x="9" y="1" width="4" height="20" rx="2" />
        <rect x="16" y="3" width="4" height="16" rx="2" />
      </svg>
      {t("Loading workspace…")}
    </p>
  );
}
