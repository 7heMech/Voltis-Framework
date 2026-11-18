/**
 * Thrown at boot when `http.requestIds` is present but is not `true` or
 * `false`. The setting decides whether each request is given an id, so
 * a value that is neither, such as the text `"false"`, fails the boot
 * rather than being read as one of them.
 *
 * Extends `Error` directly, as a configuration failure, and carries a
 * stable `code`.
 */
export class InvalidRequestIdsSettingError extends Error
{
    public static readonly displayName: string = "InvalidRequestIdsSettingError";

    public readonly code = "http-invalid-request-ids-setting" as const;

    public constructor(offendingValue: unknown, options?: { cause?: unknown })
    {
        super(
            "The 'http.requestIds' config value must be true or false, but got " +
            `${InvalidRequestIdsSettingError.describeValue(offendingValue)}.`,
            options as ErrorOptions | undefined
        );
        this.name = "InvalidRequestIdsSettingError";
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
