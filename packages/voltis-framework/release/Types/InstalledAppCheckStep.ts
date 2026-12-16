/**
 * One step of the installed-app check: what it does, in a line that
 * reads as the step runs, and the work, which throws when the step
 * finds something wrong, with a message that says what.
 */
export type InstalledAppCheckStep = {
    readonly description: string;
    readonly perform: () => Promise<void>;
};
