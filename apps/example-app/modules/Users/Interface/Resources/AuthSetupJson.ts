/**
 * Whether the app's sign-in is set up, as the set-up route answers a
 * page: yes, or what is left to do. The browser's code imports this
 * file, so it imports nothing the server runs on.
 */
export type AuthSetupJson = {
    /** Whether the database and every table signing in needs are in place. */
    readonly installed: boolean;

    /**
     * What is left to set up, in the order to do it. It is empty once
     * the app is installed, and always empty in production, where a
     * visitor is told only yes or no.
     */
    readonly steps: readonly AuthSetupStepJson[];
};

/** One thing left to set up. */
export type AuthSetupStepJson = {
    /** What is missing, as a sentence. */
    readonly summary: string;

    /** The console command that puts it right, or null when no command does. */
    readonly command: string | null;
};
