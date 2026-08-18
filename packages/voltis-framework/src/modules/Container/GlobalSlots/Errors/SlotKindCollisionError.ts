/**
 * Thrown when a slot key already holds the OTHER slot kind's state —
 * one facade name owns one slot key and one lifetime, so a
 * `GlobalServiceSlot` and a `RequestScopedServiceSlot` sharing a key
 * means two facades (one singleton, one request-scoped) were given the
 * same name. The two box shapes are incompatible, and reading across
 * them would surface far away as an undefined-property failure — so
 * every access through either primitive fails loud here instead, at
 * class-definition or boot time, naming both sides of the collision.
 */
export class SlotKindCollisionError extends Error
{
    public static readonly displayName: string = "SlotKindCollisionError";

    public readonly serviceLabel: string;
    public readonly expectedSlotKind: "GlobalServiceSlot" | "RequestScopedServiceSlot";
    public readonly foundSlotKind: string;

    public constructor(options: {
        readonly serviceLabel: string;
        readonly expectedSlotKind: "GlobalServiceSlot" | "RequestScopedServiceSlot";
        readonly foundSlotKind: string;
    })
    {
        super(
            `${options.serviceLabel} is backed by a ${options.expectedSlotKind}, but its slot key already ` +
            `holds ${options.foundSlotKind} state — one facade name owns one slot key and one lifetime. ` +
            "Two facades (one singleton, one request-scoped) are sharing a name: rename one of them, or " +
            "delete the duplicate so the name has a single owner."
        );
        this.name = "SlotKindCollisionError";
        this.serviceLabel = options.serviceLabel;
        this.expectedSlotKind = options.expectedSlotKind;
        this.foundSlotKind = options.foundSlotKind;
    }
}
