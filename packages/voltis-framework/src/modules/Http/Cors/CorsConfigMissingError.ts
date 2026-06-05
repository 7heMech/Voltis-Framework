/**
 * Thrown eagerly by `Application.boot` when the `cors` config namespace
 * is absent at boot — i.e. the app has no `config/cors.ts`.
 *
 * `config/cors.ts` is a REQUIRED config file (shipped in the
 * create-voltis template), the same way every other config file is
 * required. CORS is configured by VALUE, not by file presence — an app
 * that wants no cross-origin access ships the file with a restrictive
 * policy rather than deleting it. Deleting the file because "we don't
 * use CORS" is a deployment error, not a supported lighter-weight mode.
 * Failing loud here keeps the contract honest and the fix mechanical:
 * copy the template's `config/cors.ts` into the app.
 *
 * (CORS can also be configured programmatically via `app.cors(...)`;
 * when it is, the programmatic policy still wins, but the file must
 * remain present so the config directory stays a complete, uniform
 * contract.)
 *
 * This is a library / mechanism failure (a required config source is
 * missing), not an HTTP-status response, so it extends `Error` directly
 * rather than `HttpException` — mirroring `HttpConfigMissingError`.
 */
export class CorsConfigMissingError extends Error
{
    public static readonly displayName: string = "CorsConfigMissingError";

    public readonly code = "cors-config-missing" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "Required 'cors' config is not set. The framework needs a " +
            "'config/cors.ts' file in your app exporting a 'corsConfig' object. " +
            "Copy the template at 'packages/create-voltis/template/config/cors.ts' " +
            "into your app's 'config/' directory and reboot.",
            options as ErrorOptions | undefined
        );
        this.name = "CorsConfigMissingError";
    }
}
