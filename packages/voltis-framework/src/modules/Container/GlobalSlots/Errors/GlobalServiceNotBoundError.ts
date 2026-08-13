/**
 * Thrown when a `GlobalServiceSlot` is read through its fail-loud
 * `get()` while nothing is bound — reading a facade or helper before
 * the owning module's boot has published its service is a wiring bug,
 * never a condition to paper over with a silent default.
 *
 * The message is the single-space join of the slot's `serviceLabel`
 * (the consumer-facing surface, e.g. `"Hash.* / HashManager"`) and its
 * `bootHint` (the sentence remainder, starting with the verb phrase,
 * e.g. `"was used before the Hashing module finished its boot. …"`).
 */
export class GlobalServiceNotBoundError extends Error
{
    public static readonly displayName: string = "GlobalServiceNotBoundError";

    public readonly serviceLabel: string;

    public constructor(options: { readonly serviceLabel: string; readonly bootHint: string })
    {
        super(`${options.serviceLabel} ${options.bootHint}`);
        this.name = "GlobalServiceNotBoundError";
        this.serviceLabel = options.serviceLabel;
    }
}
