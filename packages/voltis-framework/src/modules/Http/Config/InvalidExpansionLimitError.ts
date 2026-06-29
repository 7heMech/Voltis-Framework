/**
 * Thrown at boot when a `http.bracketExpansion` limit (`maxDepth` / `maxFields`) is present but not
 * a positive whole number. Fail-loud, mirroring {@link InvalidBodySizeLimitError}: a malformed
 * tuning value is a misconfiguration that must surface at boot rather than degrade input parsing
 * silently at the first request.
 *
 * Extends `Error` directly (a configuration / mechanism failure, not a domain or HTTP error) and
 * carries a stable `code`; minification-safe via `displayName` + `this.name`.
 */
export class InvalidExpansionLimitError extends Error
{
    public static readonly displayName: string = "InvalidExpansionLimitError";

    public readonly code = "http-invalid-expansion-limit" as const;

    public constructor(source: string, offendingValue: unknown, options?: { cause?: unknown })
    {
        super(
            `${source} must be a positive whole number — but got ` +
            `${InvalidExpansionLimitError.describeValue(offendingValue)}.`,
            options as ErrorOptions | undefined
        );
        this.name = "InvalidExpansionLimitError";
    }

    private static describeValue(offendingValue: unknown): string
    {
        if (typeof offendingValue === "string")
        {
            return `'${offendingValue}'`;
        }

        return String(offendingValue);
    }
}
