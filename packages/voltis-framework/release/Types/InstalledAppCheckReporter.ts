/**
 * Where the installed-app check reports each step as it runs: when it
 * starts, with what it does, and when it passes, with how long it took.
 * Steps run one at a time, so a step that passes is the one that last
 * started. A step that fails ends the check, and the result names it.
 */
export type InstalledAppCheckReporter = {
    readonly stepStarted: (description: string) => void;
    readonly stepPassed: (elapsedMs: number) => void;
};
