/**
 * Thrown when a slot's `forFacade` receives a `facadeName` or `module`
 * literal that reduces to no alphanumeric characters — the two names
 * form the slot key and the not-bound error surface, so an empty
 * segment would derive a key no other spelling of the name can reach.
 *
 * Carries the failing field and its raw value so the message identifies
 * the caller's actual input (the value is JSON-escaped, keeping
 * non-printable input visible and terminal-safe). `slotKind` names
 * which primitive's `forFacade` rejected the name.
 */
export class InvalidFacadeSlotNameError extends Error
{
    public static readonly displayName: string = "InvalidFacadeSlotNameError";

    public readonly fieldName: "facadeName" | "module";
    public readonly receivedValue: string;
    public readonly slotKind: "GlobalServiceSlot" | "RequestScopedServiceSlot";

    public constructor(options: {
        readonly fieldName: "facadeName" | "module";
        readonly receivedValue: string;
        readonly slotKind?: "GlobalServiceSlot" | "RequestScopedServiceSlot";
    })
    {
        const slotKind = options.slotKind ?? "GlobalServiceSlot";

        super(
            `${slotKind}.forFacade received a ${options.fieldName} that reduces to no alphanumeric ` +
            `characters: ${JSON.stringify(options.receivedValue)}. The slot key needs at least one ` +
            "alphanumeric character from each name."
        );
        this.name = "InvalidFacadeSlotNameError";
        this.fieldName = options.fieldName;
        this.receivedValue = options.receivedValue;
        this.slotKind = slotKind;
    }
}
