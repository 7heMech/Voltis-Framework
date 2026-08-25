import type { Router } from 'voltis/http';
import { Clock } from 'voltis/datetime';
import { HttpGroup } from 'voltis/http';
import { DB, db } from 'voltis/database';

/**
 * Routes showcasing the database surface, split by HTTP semantics:
 *
 * - `GET /database` is a READ-ONLY tour — the server version via a
 *   scalar read, a tagged template whose interpolations become bound
 *   parameters, and the default connection's live pool statistics. A
 *   safe method never mutates: browser previews, prefetchers and
 *   crawlers can hit it freely.
 * - `POST /database` is the write half — a RETURNING insert with
 *   named parameters against a scratch table (rows are left in place;
 *   inspect them with psql, or clear up with `bun voltis db:demo`,
 *   which drops its own scratch table the same way).
 * - `GET /database/wiring` is the socket-free sibling: it reports
 *   what boot already assembled — the configured connection names,
 *   the boot check's verdict and the pool counters — so the database
 *   surface can be inspected on a machine with no server listening.
 */
export function registerDatabaseDemoRoutes(router: Router): void
{
    router.group({ prefix: '/database', middleware: [HttpGroup.Web] }, (group) =>
    {
        group.get('/', async (context) =>
        {
            // Scalar read — first column of the first row. Note the
            // response echoes the server's build string to the client:
            // fine for a dev sandbox, not something a production app
            // should expose.
            const version = await db().scalar<string>('select version()');

            // Tagged template — every ${...} compiles to a bound
            // parameter; the SQL text never contains a value.
            const visitedAt = Clock.now();
            const [taggedRow] = await db().sql<{ greeting: string; visited_at: Date }>`
                select ${'tagged templates bind every interpolation'}::text as greeting,
                       ${visitedAt.toDate()}::timestamptz as visited_at
            `;

            return context.response.json({
                version: version,
                tagged: taggedRow,
                // The facade form — same backing connection as db().
                poolStats: DB.stats(),
            });
        }).name('database.demo');

        // The write demo lives on POST, where HTTP puts mutations:
        //
        //   curl -X POST http://localhost:8080/database
        group.post('/', async (context) =>
        {
            // Demo bootstrap only — `create table if not exists` keeps
            // the route copy-paste runnable on an empty database. Real
            // apps own their schema in one place (migrations, once the
            // framework ships them), never inline with request handling.
            await db().statement(
                'create table if not exists voltis_scratch_demo '
                + '(id serial primary key, note text not null, created_at timestamptz not null default now())'
            );

            // A write with RETURNING, using named parameters — the house
            // default style. `returning *` is appended when the statement
            // has no returning clause of its own.
            const [insertedRow] = await db().insertReturning<{ id: number; note: string }>(
                'insert into voltis_scratch_demo (note) values (:note)',
                { note: `demo row inserted at ${Clock.now().toIso()}` }
            );

            return context.response.json({
                inserted: insertedRow,
                poolStats: DB.stats(),
            });
        }).name('database.insert');

        // Opens NO socket: every value here was assembled during boot.
        // That makes it the surface the minified build smoke test
        // asserts on — proving the Database module's DI registrations,
        // the DB facade slot and the boot check all survive
        // identifier mangling, without requiring a live server.
        group.get('/wiring', (context) =>
        {
            const manager = DB.current();

            return context.response.json({
                connections: manager.configuredConnectionNames(),
                bootCheck: manager.bootCheckReport()?.kind ?? null,
                poolStats: DB.stats(),
            });
        }).name('database.wiring');
    });
}
