import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";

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
 * Stub file field. `v.file()` reserves the namespace and declares the
 * surface; calling chain methods throws because the Storage module
 * isn't wired in yet.
 */
export class FileField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<UploadedFile, IsOptional, IsNullable>
{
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

    public image(): this
    {
        throw new Error("FileField.image() is not yet implemented; awaiting the Storage module.");
    }

    public mimes(_extensions: readonly string[]): this
    {
        throw new Error("FileField.mimes() is not yet implemented; awaiting the Storage module.");
    }

    public maxSize(_bytes: number): this
    {
        throw new Error("FileField.maxSize() is not yet implemented; awaiting the Storage module.");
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
