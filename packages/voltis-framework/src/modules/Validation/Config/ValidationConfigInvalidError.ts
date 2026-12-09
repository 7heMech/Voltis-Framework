/**
 * Thrown by `ValidationFrameworkModule.register` when a `validation.*`
 * value is present but outside its domain, such as a
 * `maxStringLength` that is not a whole number of at least 1. It
 * covers a present key with the wrong value only;
 * `ValidationConfigMissingError` is its sibling for a required key
 * that is absent.
 *
 * Refusing the value at boot, with the key in the message, beats a
 * limit that refuses every request, or none, once the server is
 * running. Like its sibling, this is a mistake in the application's
 * setup, not a failed validation, so it extends `Error` directly
 * rather than `ValidationException`.
 */
export class ValidationConfigInvalidError extends Error
{
    public static readonly displayName: string = "ValidationConfigInvalidError";

    public readonly code = "validation-config-invalid" as const;
    public readonly configKeyPath: string;

    public constructor(configKeyPath: string, problemDescription: string, options?: { cause?: unknown })
    {
        super(
            `Validation config value '${configKeyPath}' is invalid: ${problemDescription} ` +
            "Fix it in your app's 'config/validation.ts' and reboot.",
            options as ErrorOptions | undefined
        );
        this.name = "ValidationConfigInvalidError";
        this.configKeyPath = configKeyPath;
    }
}
