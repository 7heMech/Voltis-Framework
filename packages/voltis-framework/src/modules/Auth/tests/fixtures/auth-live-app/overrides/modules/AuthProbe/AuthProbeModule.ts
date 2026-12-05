// Composed over `queue-live-app` as `modules/AuthProbe/AuthProbeModule.ts`.
import { Auth } from "@voltis/modules/Auth/Auth";
import { LoadAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/LoadAuthenticatedUserMiddleware";
import { RequireAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/RequireAuthenticatedUserMiddleware";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import { HttpGroup } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { MiddlewareRegistrationContext } from "@voltis/modules/Http/Middleware/Types/MiddlewareRegistrationContext";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { SessionMiddleware } from "@voltis/modules/Session/Middleware/SessionMiddleware";
import { VerifyCsrfTokenMiddleware } from "@voltis/modules/Session/Middleware/VerifyCsrfTokenMiddleware";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { impersonationRule } from "./Application/ImpersonationRule";
import { AuthEventRecorder } from "./Application/Listeners/AuthEventRecorder";
import { ProbeEmailChangeCodeMail } from "./Application/Mail/ProbeEmailChangeCodeMail";
import { ProbeEmailChangeNoticeMail } from "./Application/Mail/ProbeEmailChangeNoticeMail";
import { ProbeEmailVerificationMail } from "./Application/Mail/ProbeEmailVerificationMail";
import { ProbeFirstPasswordMail } from "./Application/Mail/ProbeFirstPasswordMail";
import { ProbeMagicLinkMail } from "./Application/Mail/ProbeMagicLinkMail";
import { ProbePasswordResetMail } from "./Application/Mail/ProbePasswordResetMail";
import { users } from "./Infrastructure/Persistence/Schema/UsersTable";
import { registerAuthProbeRoutes } from "./Interface/Routes/auth-probe.routes";

/**
 * The live fixture app's one module, shaped like the shipped apps' own.
 * Live cases need an app that signs users in as a real app does. It puts
 * the session, the CSRF check and the loader in the web group and the
 * sign-in check in the auth group, listens to every auth event through
 * `AuthEventRecorder`, configures auth with the users table, a mail class
 * for each auth email and the rule in `Application/ImpersonationRule.ts`,
 * which lets anyone sign in as anyone unless a case composes another, and
 * registers the routes cases drive the app through.
 */
export class AuthProbeModule extends Module
{
    public register(): void
    {
        // Nothing to bind: the listener resolves from the dependency map.
    }

    public override middleware({ group }: MiddlewareRegistrationContext): void
    {
        group.add(HttpGroup.Web, [SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware]);
        group.add(HttpGroup.Auth, [RequireAuthenticatedUserMiddleware]);
        group.add(HttpGroup.Api, []);
    }

    public override events(events: EventRegistrar): void
    {
        events.subscribe(AuthEventRecorder);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        Auth.configure({
            users: TestUsersTable.forAuthConfigure(users),
            mail: {
                passwordReset: ProbePasswordResetMail,
                firstPassword: ProbeFirstPasswordMail,
                emailVerification: ProbeEmailVerificationMail,
                magicLink: ProbeMagicLinkMail,
                emailChangeCode: ProbeEmailChangeCodeMail,
                emailChangeNotice: ProbeEmailChangeNoticeMail,
            },
            allowImpersonationWhen: impersonationRule,
        });

        registerAuthProbeRoutes(await container.resolve(Router));
    }
}
