import { ViewError } from "#voltis/modules/View/Errors/ViewError";

/**
 * Thrown by a view's `assets()` when the entry it names is not one the
 * front end has: the build's manifest has no such entry, or, with the
 * Vite development server running, there is no such file.
 */
export class AssetEntryNotFoundError extends ViewError
{
    public static override readonly displayName: string = "AssetEntryNotFoundError";

    public override readonly code = "view-asset-entry-not-found" as const;

    /** The entry as `assets()` was given it, described for a message. */
    public readonly entry: string;

    /**
     * `entry` is the entry as it was written, already put in a form
     * that is safe to print. `explanation` is a whole sentence saying
     * why nothing was found and what to do.
     */
    public constructor(entry: string, explanation: string, options?: { cause?: unknown })
    {
        super(`assets(${entry}) names an entry the front end does not have. ${explanation}`, options);
        this.name = "AssetEntryNotFoundError";
        this.entry = entry;
    }
}
