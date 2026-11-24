import { ViewError } from "@voltis/modules/View/Errors/ViewError";

/**
 * Thrown by `attributes()` for a name it will not write: one that is not
 * a plain attribute name, or one whose value the browser runs or reads
 * as code, such as an event handler or `style`.
 */
export class InvalidAttributeNameError extends ViewError
{
    public static override readonly displayName: string = "InvalidAttributeNameError";

    public override readonly code = "view-invalid-attribute-name" as const;

    public readonly attributeName: string;

    /**
     * `explanation` is the whole sentence that follows the name: why it
     * is refused, and what to write instead.
     */
    public constructor(attributeName: string, explanation: string, options?: { cause?: unknown })
    {
        super(`attributes() cannot write the attribute ${JSON.stringify(attributeName)}. ${explanation}`, options);
        this.name = "InvalidAttributeNameError";
        this.attributeName = attributeName;
    }
}
