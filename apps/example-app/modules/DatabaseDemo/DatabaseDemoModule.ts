import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { registerDatabaseDemoRoutes } from '@modules/DatabaseDemo/Interface/Routes/database-demo.routes';

/**
 * Showcase module for the framework's database surface — the db()
 * helper and DB facade, tagged-template SQL, named parameters,
 * RETURNING verbs, transactions, pool statistics, and the typed query
 * builder — over both channels. HTTP: the direct-SQL routes (a
 * read-only `GET /database` tour, the write demo on `POST /database`,
 * the transactions tour on `POST /database/transaction`, the
 * socket-free `GET /database/wiring`) and the query-builder group
 * (`GET /database/query-builder/compile`, socket-free; the read tour
 * on `GET /database/query-builder`; the write tour on
 * `POST /database/query-builder`; `GET /database/query-builder/stream`;
 * `GET /database/query-builder/page` and
 * `GET /database/query-builder/offset-page`, both read from the
 * request). Console: `bun voltis db:demo` and `bun voltis db:query-demo`.
 *
 * It is Interface-plus-Schema only: it has no domain of its own and
 * exists purely to demonstrate how a real app talks to its database.
 * The two `table()` declarations the builder types against live in
 * `Infrastructure/Persistence/Schema/`; see
 * `Interface/Routes/database-demo.routes.ts` and the two commands under
 * `Interface/Commands/` for the worked examples.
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
