import type { InstalledAppCheckReporter } from "./InstalledAppCheckReporter";

/** What the installed-app check builds from, and where it reports its steps. */
export type InstalledAppCheckOptions = {
    /** The framework package's folder, `packages/voltis-framework`. */
    readonly frameworkRootPath: string;

    /** The `create-voltis` package's folder, `packages/create-voltis`. */
    readonly createVoltisRootPath: string;

    readonly reporter: InstalledAppCheckReporter;
};
