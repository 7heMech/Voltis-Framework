import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";

/**
 * Stub rule classes for file-upload validation. Real implementations
 * are deferred until the Storage module ships and a concrete
 * `UploadedFile` type is in place.
 *
 * The stubs return a failure string per the `ValidationRule` contract
 * (rules never throw on validation failure) — wiring one of these
 * into a schema today produces a clean field error rather than
 * crashing the validation pipeline under an unhandled rejection.
 */

export class ImageRule implements ValidationRule<unknown>
{
    public readonly name: string = "image";

    public validate(): RuleResult
    {
        return "File-upload validation is not yet available — awaiting the Storage module.";
    }
}

export class MimesRule implements ValidationRule<unknown>
{
    public readonly name: string = "mimes";

    public configure(_parameters: Record<string, unknown>): void
    {
    }

    public validate(): RuleResult
    {
        return "File-upload validation is not yet available — awaiting the Storage module.";
    }
}

export class MimeTypesRule implements ValidationRule<unknown>
{
    public readonly name: string = "mimeTypes";

    public configure(_parameters: Record<string, unknown>): void
    {
    }

    public validate(): RuleResult
    {
        return "File-upload validation is not yet available — awaiting the Storage module.";
    }
}

export class DimensionsRule implements ValidationRule<unknown>
{
    public readonly name: string = "dimensions";

    public configure(_parameters: Record<string, unknown>): void
    {
    }

    public validate(): RuleResult
    {
        return "File-upload validation is not yet available — awaiting the Storage module.";
    }
}

export class FileSizeRule implements ValidationRule<unknown>
{
    public readonly name: string = "fileSize";

    public configure(_parameters: Record<string, unknown>): void
    {
    }

    public validate(): RuleResult
    {
        return "File-upload validation is not yet available — awaiting the Storage module.";
    }
}

export class ExtensionsRule implements ValidationRule<unknown>
{
    public readonly name: string = "extensions";

    public configure(_parameters: Record<string, unknown>): void
    {
    }

    public validate(): RuleResult
    {
        return "File-upload validation is not yet available — awaiting the Storage module.";
    }
}
