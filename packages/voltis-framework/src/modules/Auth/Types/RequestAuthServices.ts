import type { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import type { AuthTransactionGate } from "#voltis/modules/Auth/Internal/AuthTransactionGate";
import type { ConfiguredAuth } from "#voltis/modules/Auth/Internal/ConfiguredAuth";
import type { ImpersonationRuleCheck } from "#voltis/modules/Auth/Internal/ImpersonationRuleCheck";
import type { PasswordSignIn } from "#voltis/modules/Auth/Internal/PasswordSignIn";
import type { RequestSessionControl } from "#voltis/modules/Auth/Internal/RequestSessionControl";
import type { UserSessionRevoker } from "#voltis/modules/Auth/Internal/UserSessionRevoker";
import type { MagicLinkManager } from "#voltis/modules/Auth/MagicLinkManager";
import type { PasswordManager } from "#voltis/modules/Auth/PasswordManager";
import type { FrameworkEventDispatcher } from "#voltis/modules/Events/FrameworkEventDispatcher";
import type { EmailAddressChange } from "#voltis/modules/Auth/Internal/EmailAddressChange";

/**
 * The services every request's `context.auth` works through. They are
 * built once, as the Auth module registers, and handed to each
 * request's `RequestAuth` as one object. None of them holds a user.
 */
export type RequestAuthServices = {
    readonly configuredAuth: ConfiguredAuth;
    readonly transactionGate: AuthTransactionGate;
    readonly passwordSignIn: PasswordSignIn;
    readonly passwordManager: PasswordManager;
    readonly magicLinkManager: MagicLinkManager;
    readonly emailAddressChange: EmailAddressChange;
    readonly sessionRevoker: UserSessionRevoker;
    readonly sessionControl: RequestSessionControl;
    readonly impersonationRuleCheck: ImpersonationRuleCheck;
    readonly frameworkEvents: FrameworkEventDispatcher;
    readonly settings: AuthSettings;
};
