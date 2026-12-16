/**
 * Thrown at boot when a `http.jsonBody` limit (`maxDepth` or
 * `maxValues`) is present but not a positive whole number no larger
 * than the largest safe integer. A limit that is not one would let
 * every JSON body through, or refuse every one, so the boot fails
 * rather than the first request finding out.
 *
 * Extends `Error` directly: a mistake in the configuration, not a
 * domain or HTTP error. `settingName` names the setting, and
 * `offendingValue` holds what it was given.
 */
export class InvalidJsonBodyLimitError extends Error
{
    public static readonly displayName: string = "InvalidJsonBodyLimitError";

    public readonly code = "http-invalid-json-body-limit" as const;

    public readonly settingName: string;
    public readonly offendingValue: unknown;

    public constructor(settingName: string, offendingValue: unknown, options?: { cause?: unknown })
    {
        super(
            `The '${settingName}' setting in config/http.ts must be a positive whole number no larger than ${Number.MAX_SAFE_INTEGER}, and was given ` +
            `${InvalidJsonBodyLimitError.describeValue(offendingValue)}.`,
            options as ErrorOptions | undefined
        );
        this.name = "InvalidJsonBodyLimitError";
        this.settingName = settingName;
        this.offendingValue = offendingValue;
    }

    private static describeValue(offendingValue: unknown): string
    {
        return typeof offendingValue === "string" ? `the text '${offendingValue}'` : String(offendingValue);
    }
}
