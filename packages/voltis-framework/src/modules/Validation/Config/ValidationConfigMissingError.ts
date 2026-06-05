/**
 * Thrown eagerly by `ValidationFrameworkModule.register` when a required
 * `validation.*` config key is absent from the merged config tree at
 * boot — i.e. the app has no `config/validation.ts` (or it exists but is
 * missing a core key).
 *
 * `config/validation.ts` is a REQUIRED config file (shipped in the
 * create-voltis template), the same way every other config file is
 * required. The framework reads `validation.maxArrayItems` — the
 * resource-safety cap that rejects oversized `v.array(...)` payloads
 * before per-item validation begins — so a missing file fails the boot
 * loudly rather than enforcing a cap the operator never declared. The fix
 * is mechanical: copy the template's `config/validation.ts` into the app.
 *
 * This is a library / mechanism failure (a required config source is
 * missing), distinct from {@link ValidationException} which signals that
 * user *input* was invalid. It therefore extends `Error` directly rather
 * than `ValidationException` — mirroring `HttpConfigMissingError`.
 */
export class ValidationConfigMissingError extends Error
{
    public static readonly displayName: string = "ValidationConfigMissingError";

    public readonly code = "validation-config-missing" as const;
    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required Validation config key '${missingKey}' is not set. The Validation ` +
            `module needs a 'config/validation.ts' file in your app exporting a ` +
            `'validationConfig' object with the canonical defaults. Copy the template at ` +
            `'packages/create-voltis/template/config/validation.ts' into your app's ` +
            `'config/' directory and reboot.`,
            options as ErrorOptions | undefined
        );
        this.name = "ValidationConfigMissingError";
        this.missingKey = missingKey;
    }
}
