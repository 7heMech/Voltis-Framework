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
 * request), and the tier-1 repository group under `/database/repository`.
 * Console: `bun voltis db:demo` and `bun voltis db:query-demo`.
 *
 * It has no domain of its own: it exists to demonstrate how a real app
 * talks to its database. The two `table()` declarations the builder
 * types against live in `Infrastructure/Persistence/Schema/`, and
 * `DemoUserRepository` beside them is the tier-1 repository over them —
 * the rows themselves, tracked, with each user's team as a relation —
 * injected straight into `DemoUserController`. See
 * `Interface/Routes/database-demo.routes.ts` and the two commands under
 * `Interface/Commands/` for the worked examples.
 */
export class DatabaseDemoModule extends Module
{
    public static readonly displayName: string = 'DatabaseDemoModule';

    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the routes and commands reach the database via
        // db() / DB, which the framework wires at boot, and a tier-1
        // repository is a concrete class the container builds on its own
        // — DemoUserController injects DemoUserRepository directly.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerDatabaseDemoRoutes(router);
    }
}
