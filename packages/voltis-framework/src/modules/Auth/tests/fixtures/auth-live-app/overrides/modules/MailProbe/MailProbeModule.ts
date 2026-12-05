// Composed over `queue-live-app` as `modules/MailProbe/MailProbeModule.ts`.
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { registerMailProbeRoutes } from "./Interface/Routes/mail-probe.routes";

/**
 * A module the auth mail live cases add to the auth live app beside its
 * `AuthProbe` module. Those cases ask for each auth email the way a
 * visitor's page does, and read what a page reads while a queue worker
 * has not yet sent it and once it has, and the shared probe's routes
 * stop at sign-in and a reset link. It registers the routes for a magic
 * link, the email verification code and a change of email address, and
 * nothing else: the web group's middleware and `Auth.configure()` are
 * `AuthProbe`'s.
 */
export class MailProbeModule extends Module
{
    public register(): void
    {
        // Nothing to bind: the routes are closures.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerMailProbeRoutes(await container.resolve(Router));
    }
}
