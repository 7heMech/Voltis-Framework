/**
 * Thrown when a slot's `bind` receives null or undefined forced past
 * its non-nullable parameter types (casts, plain JavaScript callers).
 * Silently accepting either would corrupt the slot's contract: null
 * reads back as unbound, and undefined inverts `isBound()` / `get()`
 * because only null means unbound.
 *
 * `slotKind` names which primitive rejected the write — the singleton
 * `GlobalServiceSlot` (binding a service instance) or the
 * `RequestScopedServiceSlot` (binding its token/container recipe).
 */
export class NullServiceBindError extends Error
{
    public static readonly displayName: string = "NullServiceBindError";

    public readonly serviceLabel: string;
    public readonly receivedValue: "null" | "undefined";
    public readonly slotKind: "GlobalServiceSlot" | "RequestScopedServiceSlot";

    public constructor(options: {
        readonly serviceLabel: string;
        readonly receivedValue: "null" | "undefined";
        readonly slotKind?: "GlobalServiceSlot" | "RequestScopedServiceSlot";
    })
    {
        const slotKind = options.slotKind ?? "GlobalServiceSlot";

        super(
            `${slotKind}.bind received ${options.receivedValue} for ${options.serviceLabel} — ` +
            "a slot holds exactly one non-null service (null is the unbound sentinel). " +
            "Bind a real instance, or call reset() to unbind."
        );
        this.name = "NullServiceBindError";
        this.serviceLabel = options.serviceLabel;
        this.receivedValue = options.receivedValue;
        this.slotKind = slotKind;
    }
}
