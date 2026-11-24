import { ViewError } from "@voltis/modules/View/Errors/ViewError";

/**
 * Thrown by the sanitiser when it is given anything but a string. It
 * cleans HTML text and never converts a value for the caller, so a
 * mistake such as passing a whole record is reported, not shown as
 * "[object Object]".
 */
export class InvalidSanitiserInputError extends ViewError
{
    public static override readonly displayName: string = "InvalidSanitiserInputError";

    public override readonly code = "view-invalid-sanitiser-input" as const;

    public readonly receivedType: string;

    public constructor(receivedType: string, options?: { cause?: unknown })
    {
        super(`sanitise() expects a string of HTML, got ${receivedType}.`, options);
        this.name = "InvalidSanitiserInputError";
        this.receivedType = receivedType;
    }
}
