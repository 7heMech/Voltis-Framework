import { FieldValidator } from "#voltis/modules/Validation/FieldValidator";
import { FileFieldNotSupportedError } from "#voltis/modules/Validation/Fields/Errors/FileFieldNotSupportedError";

/**
 * TODO:
 * Placeholder shape for an uploaded file. The real type lands with the
 * Storage module — at that point this stub becomes a re-export and
 * `FileField` validates against the shipped type rather than this
 * placeholder.
 */
export type UploadedFile = {
    readonly name: string;
    readonly size: number;
    readonly mimeType: string;
    readonly bytes: () => Promise<Uint8Array>;
};

/**
 * TODO:
 * The field `v.file()` returns once file-upload validation is
 * supported. Until then, building one throws `FileFieldNotSupportedError`,
 * so no schema can take a value as an uploaded file without checking
 * it. The class keeps the presence methods every field has, so code
 * written against it type-checks and then fails with that error rather
 * than with a missing method.
 */
export class FileField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<UploadedFile, IsOptional, IsNullable>
{
    public constructor()
    {
        super();
        throw new FileFieldNotSupportedError();
    }

    public required(): FileField<false, IsNullable>
    {
        this.markRequired();
        return this as unknown as FileField<false, IsNullable>;
    }

    public optional(): FileField<true, IsNullable>
    {
        this.markOptional();
        return this as unknown as FileField<true, IsNullable>;
    }

    public nullable(): FileField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as FileField<IsOptional, true>;
    }

    public nullish(): FileField<true, true>
    {
        this.markNullish();
        return this as unknown as FileField<true, true>;
    }

    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "object" || value === null)
        {
            return "The :attribute field must be an uploaded file.";
        }

        return null;
    }

    protected override cloneEmpty(): FileField<IsOptional, IsNullable>
    {
        return new FileField<IsOptional, IsNullable>();
    }
}
