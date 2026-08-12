/**
 * Thrown at boot when a `http.securityHeaders` value is present but outside
 * its honest domain — a wrong enum spelling, a non-safe-integer HSTS
 * `maxAgeSeconds`, or a policy string carrying header-unsafe characters
 * (the CR/LF header-injection guard). Fail-loud, mirroring
 * {@link InvalidExpansionLimitError}: a malformed hardening value is a
 * misconfiguration that must surface at boot rather than silently weaken
 * every response at runtime.
 *
 * Extends `Error` directly (a configuration / mechanism failure, not a
 * domain or HTTP error) and carries a stable `code`; minification-safe via
 * `displayName` + `this.name`. The `requirement` segment names the
 * violated rule because the block's keys have different domains — the
 * message pins exactly which validator fired.
 */
export class InvalidSecurityHeadersConfigError extends Error
{
    public static readonly displayName: string = "InvalidSecurityHeadersConfigError";

    public readonly code = "http-invalid-security-headers-config" as const;

    public constructor(source: string, requirement: string, offendingValue: unknown, options?: { cause?: unknown })
    {
        super(
            `${source} ${requirement} — but got ` +
            `${InvalidSecurityHeadersConfigError.describeValue(offendingValue)}.`,
            options as ErrorOptions | undefined
        );
        this.name = "InvalidSecurityHeadersConfigError";
    }

    private static describeValue(offendingValue: unknown): string
    {
        if (typeof offendingValue === "string")
        {
            return `'${offendingValue}'`;
        }

        // Arrays and objects render as JSON so they stay distinguishable from
        // the primitives bare String() would collapse them into — String([])
        // is "", String([5]) is "5", and String({}) is "[object Object]", all
        // misleading in a message whose whole job is naming what was
        // configured. JSON.stringify can itself throw (circular structures),
        // so the typed error always falls back to a typeof tag rather than
        // being replaced by a rendering failure.
        if (typeof offendingValue === "object" && offendingValue !== null)
        {
            try
            {
                return JSON.stringify(offendingValue) ?? String(offendingValue);
            }
            catch
            {
                return `[unrenderable ${typeof offendingValue}]`;
            }
        }

        return String(offendingValue);
    }
}
