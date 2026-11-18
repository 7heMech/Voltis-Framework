/**
 * Thrown at boot when the `errorViews` an application declares on its
 * HTTP kernel cannot be used: a key that is neither `default` nor a
 * status from 400 to 599 written as a plain whole number, a value that
 * is not a view class, or one key mapped twice.
 *
 * Extends `Error` directly, as a configuration failure, and carries a
 * stable `code`.
 */
export class InvalidErrorViewMappingError extends Error
{
    public static readonly displayName: string = "InvalidErrorViewMappingError";

    public readonly code = "http-invalid-error-view-mapping" as const;

    /** The key of the mapping that was refused, as it was written. */
    public readonly mappingKey: string;

    public constructor(mappingKey: string, explanation: string, options?: { cause?: unknown })
    {
        super(
            `The errorViews entry '${mappingKey}' on the HTTP kernel cannot be used: ${explanation}`,
            options as ErrorOptions | undefined
        );
        this.name = "InvalidErrorViewMappingError";
        this.mappingKey = mappingKey;
    }
}
