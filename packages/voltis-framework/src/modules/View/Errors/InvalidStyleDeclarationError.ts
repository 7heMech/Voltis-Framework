import { ViewError } from "@voltis/modules/View/Errors/ViewError";

/**
 * Thrown by `styles()` when a declaration cannot be written into a
 * `style` attribute safely: a property name that is not a plain camelCase
 * name, or a value that is not text or a number, or that holds something
 * which could end the declaration, start another one, or load an address.
 *
 * The message names the property and says what was wrong with it. It
 * never repeats the value, which may be a visitor's.
 */
export class InvalidStyleDeclarationError extends ViewError
{
    public static override readonly displayName: string = "InvalidStyleDeclarationError";

    public override readonly code = "view-invalid-style-declaration" as const;

    public readonly propertyName: string;

    public constructor(propertyName: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(
            propertyName === ""
                ? `styles() could not be used: ${problemDescription}`
                : `The style '${propertyName}' given to styles() cannot be written: ${problemDescription}`,
            options
        );
        this.name = "InvalidStyleDeclarationError";
        this.propertyName = propertyName;
    }
}
