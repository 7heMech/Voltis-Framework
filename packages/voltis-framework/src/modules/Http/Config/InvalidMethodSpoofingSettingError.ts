/**
 * Thrown at boot when `http.allowMethodSpoofing` is present but is not
 * `true` or `false`. The setting decides whether a form may change the
 * method a request is handled as, so a value that is neither, such as
 * the text `"false"`, fails the boot rather than being read as one of
 * them.
 *
 * Extends `Error` directly, as a configuration failure, and carries a
 * stable `code`.
 */
export class InvalidMethodSpoofingSettingError extends Error
{
    public static readonly displayName: string = "InvalidMethodSpoofingSettingError";

    public readonly code = "http-invalid-method-spoofing-setting" as const;

    public constructor(offendingValue: unknown, options?: { cause?: unknown })
    {
        super(
            "The 'http.allowMethodSpoofing' config value must be true or false, but got " +
            `${InvalidMethodSpoofingSettingError.describeValue(offendingValue)}.`,
            options as ErrorOptions | undefined
        );
        this.name = "InvalidMethodSpoofingSettingError";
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
