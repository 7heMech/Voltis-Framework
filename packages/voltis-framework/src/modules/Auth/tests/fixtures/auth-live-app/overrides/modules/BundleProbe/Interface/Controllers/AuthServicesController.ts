// Composed over `queue-live-app` as `modules/BundleProbe/Interface/Controllers/AuthServicesController.ts`.
import { Auth } from "#voltis/modules/Auth/Auth";
import type { AuthManager } from "#voltis/modules/Auth/AuthManager";
import { EmailVerification } from "#voltis/modules/Auth/EmailVerification";
import type { EmailVerifier } from "#voltis/modules/Auth/EmailVerifier";
import type { MagicLinkManager } from "#voltis/modules/Auth/MagicLinkManager";
import { MagicLinks } from "#voltis/modules/Auth/MagicLinks";
import type { PasswordManager } from "#voltis/modules/Auth/PasswordManager";
import { Passwords } from "#voltis/modules/Auth/Passwords";
import type { Context } from "#voltis/modules/Http/Context";
import { Controller } from "#voltis/modules/Http/Controllers/Controller";
import { bindController } from "#voltis/modules/Http/Controllers/ControllerBinder";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";

/**
 * A controller of the app's own whose constructor takes auth's four
 * services by their types, as an application's controller does. The
 * container finds each by the type name its parameter is written with,
 * and a minified build renames every class, so in the bundle a service
 * is found only when the Auth module registered it under that name, and
 * never under its class's own. Its one action answers, for each
 * service, whether the instance it was given is the one the service's
 * facade fronts.
 */
export class AuthServicesControllerDefinition extends Controller
{
    public constructor(
        private readonly authManager: AuthManager,
        private readonly passwordManager: PasswordManager,
        private readonly emailVerifier: EmailVerifier,
        private readonly magicLinkManager: MagicLinkManager
    )
    {
        super();
    }

    public show(context: Context): HttpResponse
    {
        return context.response.json({
            AuthManager: this.authManager === Auth.current(),
            PasswordManager: this.passwordManager === Passwords.current(),
            EmailVerifier: this.emailVerifier === EmailVerification.current(),
            MagicLinkManager: this.magicLinkManager === MagicLinks.current(),
        });
    }
}

export const AuthServicesController = bindController(AuthServicesControllerDefinition);
