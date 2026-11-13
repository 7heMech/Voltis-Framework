import { readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * What the test tells every writer through the control file: the instant
 * the framework clock reads, so every writer crosses midnight at once, and
 * whether to stop writing.
 */
export type SharedLogControlState = {
    readonly now: string;
    readonly stop: boolean;
};

/**
 * The control file the shared-log-file cases steer their writers with.
 * The test replaces it whole, through a rename, so a writer reading it at
 * the same moment reads the state before or after, never half of one.
 */
export class SharedLogControl
{
    public static write(controlPath: string, state: SharedLogControlState): void
    {
        const partialPath = `${controlPath}.partial`;

        writeFileSync(partialPath, JSON.stringify(state), "utf-8");
        renameSync(partialPath, controlPath);
    }

    /** The state in the control file, refusing a file that holds anything else. */
    public static read(controlPath: string): SharedLogControlState
    {
        const parsedState: unknown = JSON.parse(readFileSync(controlPath, "utf-8"));

        if (typeof parsedState !== "object" || parsedState === null)
        {
            throw new Error(`The control file ${controlPath} does not hold an object.`);
        }

        const now: unknown = Reflect.get(parsedState, "now");
        const stop: unknown = Reflect.get(parsedState, "stop");

        if (typeof now !== "string" || typeof stop !== "boolean")
        {
            throw new Error(`The control file ${controlPath} needs a string "now" and a boolean "stop".`);
        }

        return { now: now, stop: stop };
    }
}
