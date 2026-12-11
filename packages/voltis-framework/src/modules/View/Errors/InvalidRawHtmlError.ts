import { ViewError } from "#voltis/modules/View/Errors/ViewError";

/**
 * Thrown by `raw()` when it is given anything but a string. `raw()` marks
 * HTML as safe to write unescaped, so it takes exactly the text to write
 * and never converts a value for the caller.
 */
export class InvalidRawHtmlError extends ViewError
{
    public static override readonly displayName: string = "InvalidRawHtmlError";

    public override readonly code = "view-invalid-raw-html" as const;

    public readonly receivedType: string;

    public constructor(receivedType: string, options?: { cause?: unknown })
    {
        super(`raw() expects a string, got ${receivedType}.`, options);
        this.name = "InvalidRawHtmlError";
        this.receivedType = receivedType;
    }
}
