/** How one set-up step ended, with what went wrong when it failed. */
export type SetUpStepOutcome =
    | { readonly outcome: "completed" }
    | { readonly outcome: "failed"; readonly detail: string };

/**
 * One step of setting up a new app after the starter is copied. Each has
 * a command a person can run by hand in the app's folder, which the
 * command prints when the step is left to them or fails.
 */
export type SetUpStep = {
    readonly startMessage: string;
    readonly doneMessage: string;
    readonly handCommand: string;
    readonly perform: () => Promise<SetUpStepOutcome>;
};
