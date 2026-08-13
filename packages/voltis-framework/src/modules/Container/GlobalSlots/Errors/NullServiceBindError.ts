/**
 * Thrown when `GlobalServiceSlot.bind` receives null or undefined
 * forced past the non-nullable `ServiceType` constraint (casts, plain
 * JavaScript callers). Silently accepting either would corrupt the
 * slot's contract: null reads back as unbound, and undefined inverts
 * `isBound()` / `get()` because only null means unbound.
 */
export class NullServiceBindError extends Error
{
    public static readonly displayName: string = "NullServiceBindError";

    public readonly serviceLabel: string;
    public readonly receivedValue: "null" | "undefined";

    public constructor(options: { readonly serviceLabel: string; readonly receivedValue: "null" | "undefined" })
    {
        super(
            `GlobalServiceSlot.bind received ${options.receivedValue} for ${options.serviceLabel} — ` +
            "a slot holds exactly one non-null service (null is the unbound sentinel). " +
            "Bind a real instance, or call reset() to unbind."
        );
        this.name = "NullServiceBindError";
        this.serviceLabel = options.serviceLabel;
        this.receivedValue = options.receivedValue;
    }
}
