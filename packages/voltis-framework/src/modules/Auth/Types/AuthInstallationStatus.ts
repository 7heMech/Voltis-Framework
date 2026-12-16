import type { AuthInstallationGapReport } from "#voltis/modules/Auth/Types/AuthInstallationGapReport";

/**
 * What `Auth.installationStatus()` answers: that everything signing in
 * needs is in place, or each thing that is missing.
 *
 *   ```ts
 *   const status = await Auth.installationStatus();
 *
 *   if (status.installed === false)
 *   {
 *       showSetUpSteps(status.missing);
 *   }
 *   ```
 */
export type AuthInstallationStatus =
    | { readonly installed: true }
    | { readonly installed: false; readonly missing: readonly AuthInstallationGapReport[] };
