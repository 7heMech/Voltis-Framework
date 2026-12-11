import { AuthError } from "#voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by `AuthFrameworkModule.register` when a required `auth.*`
 * config key is absent at boot. Every app ships `config/auth.ts`, so a
 * missing key means a missing file, and no default stands in for it:
 * the pages a browser is sent to are the app's own, and the framework
 * cannot guess their addresses.
 */
export class AuthConfigMissingError extends AuthError
{
    public static override readonly displayName: string = "AuthConfigMissingError";

    public override readonly code = "auth-config-missing" as const;

    public readonly missingKey: string;

    public constructor(missingKey: string, options?: { cause?: unknown })
    {
        super(
            `Required Auth config key '${missingKey}' is not set. The Auth module needs a 'config/auth.ts' file in your app, ` +
            "exporting at least the addresses of the app's auth pages. Copy the template at " +
            "'packages/create-voltis/template/config/auth.ts' into your app's 'config/' directory and reboot.",
            options
        );
        this.name = "AuthConfigMissingError";
        this.missingKey = missingKey;
    }
}
