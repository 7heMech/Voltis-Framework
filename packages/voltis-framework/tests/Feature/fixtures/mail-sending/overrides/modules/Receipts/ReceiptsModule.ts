// Composed over `minimal-app` as `modules/Receipts/ReceiptsModule.ts`.
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Router } from "#voltis/modules/Http/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { registerReceiptRoutes } from "./Interface/Routes/receipts.routes";

/**
 * The module the mail feature suite composes into minimal-app: a mail
 * class with a mail view, the routes that send and queue it, and a
 * command that sends it, all through the app's default mailer, which
 * writes each mail to the log.
 */
export class ReceiptsModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the mail class, its wording and the command
        // resolve from the dependency map.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerReceiptRoutes(router);
    }
}
