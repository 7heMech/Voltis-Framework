/**
 * Thrown eagerly by `Application.boot` when a required `app.*` config
 * key is absent from the merged config tree at boot — i.e. the app has
 * no `config/app.ts` (or it exists but is missing a core key).
 *
 * `config/app.ts` is a REQUIRED config file (shipped in the
 * create-voltis template), the same way every other config file is
 * required. The framework reads `app.hostname` and `app.port` to bind
 * the server, and those keys come *only* from `config/app.ts` (via the
 * validated `env()` tree) — there is no framework-side default, so a
 * missing file fails the boot loudly rather than binding an address the
 * developer never chose. The fix is mechanical: copy the template's
 * `config/app.ts` into the app.
 *
 * This is a library / mechanism failure (a required config source is
 * missing), not an HTTP-status response, so it extends `Error`
 * directly rather than any HTTP/domain exception base — mirroring
 * `HttpConfigMissingError`.
 */
export class AppConfigMissingError extends Error
{
    public static readonly displayName: string = "AppConfigMissingError";

    public readonly code = "app-config-missing" as const;
    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required app config key '${missingKey}' is not set. The framework reads ` +
            `'app.hostname' and 'app.port' from a 'config/app.ts' file in your app to ` +
            `bind the server, and these values come only from that file — so a missing ` +
            `'config/app.ts' is never a supported lighter-weight mode. Copy the template ` +
            `at 'packages/create-voltis/template/config/app.ts' into your app's ` +
            `'config/' directory and reboot.`,
            options as ErrorOptions | undefined
        );
        this.name = "AppConfigMissingError";
        this.missingKey = missingKey;
    }
}
