/**
 * Thrown eagerly by `HttpFrameworkModule.register` when the `http`
 * config namespace is absent at boot — i.e. the app has no
 * `config/http.ts`.
 *
 * `config/http.ts` is a REQUIRED config file (shipped in the
 * create-voltis template), the same way every other config file is
 * required. Trusted-proxy support is opt-in by VALUE — the template
 * ships the file with `trustedProxies: ''` (direct-connection mode) —
 * but the file itself must be present so the setting is discoverable and
 * explicit. Failing loud here keeps the contract honest and the fix
 * mechanical: copy the template's `config/http.ts` into the app.
 *
 * This is a library / mechanism failure (a required config source is
 * missing), not an HTTP-status response, so it extends `Error` directly
 * rather than `HttpException`.
 */
export class HttpConfigMissingError extends Error
{
    public static readonly displayName: string = "HttpConfigMissingError";

    public readonly code = "http-config-missing" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "Required 'http' config is not set. The HTTP module needs a " +
            "'config/http.ts' file in your app exporting an 'httpConfig' object. " +
            "Copy the template at 'packages/create-voltis/template/config/http.ts' " +
            "into your app's 'config/' directory and reboot.",
            options as ErrorOptions | undefined
        );
        this.name = "HttpConfigMissingError";
    }
}
