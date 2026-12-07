import type { AuthInstallationGap } from "@voltis/modules/Auth/Enums/AuthInstallationGap";

/**
 * One thing signing in needs that the app does not have yet, as an
 * entry of `Auth.installationStatus()`: which it is, a sentence that
 * says so, and the console command that puts it right.
 *
 * The sentence names tables and columns, so it is for the app's own
 * developer: a page shows it outside production only.
 */
export type AuthInstallationGapReport = {
    readonly gap: AuthInstallationGap;

    /** What is missing, as a sentence for the app's developer. */
    readonly summary: string;

    /**
     * The console command that puts it right, or `null` when no command
     * does: a setting to change, or a column of the app's own to add.
     */
    readonly command: string | null;
};
