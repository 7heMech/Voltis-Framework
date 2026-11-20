import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { registerWelcomeRoutes } from '@modules/Welcome/Interface/Routes/welcome.routes';

/**
 * The starter module, in the shape every module takes: Interface/
 * holds its routes and controller, resources/ holds its page, written
 * in Vue for the browser, and Domain/, Application/ and
 * Infrastructure/ wait for the code that belongs in each. Build your
 * first module beside it, then delete it, and its line in
 * shared/resources/router.ts with it.
 */
export class WelcomeModule extends Module
{
    public static readonly displayName: string = 'WelcomeModule';

    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the controller has no dependencies.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerWelcomeRoutes(router);
    }
}
