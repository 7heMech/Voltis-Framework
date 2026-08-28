import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { registerDatabaseDemoRoutes } from '@modules/DatabaseDemo/Interface/Routes/database-demo.routes';

/**
 * Showcase module for the framework's database surface — the db()
 * helper and DB facade, tagged-template SQL, named parameters,
 * RETURNING verbs, transactions, and pool statistics, over both
 * channels: HTTP routes (a read-only `GET /database` tour, the write
 * demo on `POST /database`, the transactions tour on
 * `POST /database/transaction`) and a console command
 * (`bun voltis db:demo`).
 *
 * It is deliberately Interface-only: it has no domain of its own and
 * exists purely to demonstrate how a real app talks to its database.
 * See `Interface/Routes/database-demo.routes.ts` and
 * `Interface/Commands/DatabaseDemoCommand.ts` for the worked examples.
 */
export class DatabaseDemoModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the route and command reach the database via
        // db() / DB, which the framework wires at boot. Services that
        // prefer explicit wiring constructor-inject DatabaseConnection
        // instead — both surfaces share the same backing objects.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerDatabaseDemoRoutes(router);
    }
}
