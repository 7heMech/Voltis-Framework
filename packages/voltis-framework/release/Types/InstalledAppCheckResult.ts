/**
 * How the installed-app check ended. `passed` means every step passed,
 * and the check's folder was removed. `failed` names the step that
 * failed and what it found, and the folder that holds the app and the
 * files it was made from, which is kept so they can be looked at.
 */
export type InstalledAppCheckResult =
    | { readonly outcome: "passed" }
    | {
        readonly outcome: "failed";
        readonly failedStep: string;
        readonly detail: string;
        readonly workFolderPath: string;
    };
