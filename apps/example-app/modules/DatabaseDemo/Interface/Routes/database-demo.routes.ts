import type { Router } from 'voltis/http';
import { Clock } from 'voltis/datetime';
import { HttpGroup } from 'voltis/http';
import { DB, db } from 'voltis/database';

/**
 * Routes showcasing the database surface. `GET /database` returns a
 * JSON tour of the raw-SQL API: the server version via a scalar read,
 * a tagged template whose interpolations become bound parameters, a
 * RETURNING insert with named parameters against a scratch table
 * (left in place — inspect it with psql afterwards), and the default
 * connection's live pool statistics.
 *
 * `GET /database/wiring` is its socket-free sibling: it reports what
 * boot already assembled — the configured connection names, the boot
 * check's verdict and the pool counters — so the database surface can
 * be inspected on a machine with no server listening.
 */
export function registerDatabaseDemoRoutes(router: Router): void
{
    router.group({ prefix: '/database', middleware: [HttpGroup.Web] }, (group) =>
    {
        group.get('/', async (context) =>
        {
            // Scalar read — first column of the first row.
            const version = await db().scalar<string>('select version()');

            // Tagged template — every ${...} compiles to a bound
            // parameter; the SQL text never contains a value.
            const visitedAt = Clock.now();
            const [taggedRow] = await db().sql<{ greeting: string; visited_at: Date }>`
                select ${'tagged templates bind every interpolation'}::text as greeting,
                       ${visitedAt.toDate()}::timestamptz as visited_at
            `;

            // A write with RETURNING, using named parameters — the house
            // default style. `returning *` is appended when the statement
            // has no returning clause of its own.
            await db().statement(
                'create table if not exists voltis_scratch_demo '
                + '(id serial primary key, note text not null, created_at timestamptz not null default now())'
            );
            const [insertedRow] = await db().insertReturning<{ id: number; note: string }>(
                'insert into voltis_scratch_demo (note) values (:note)',
                { note: `demo route visited at ${visitedAt.toIso()}` }
            );

            return context.response.json({
                version: version,
                tagged: taggedRow,
                inserted: insertedRow,
                // The facade form — same backing connection as db().
                poolStats: DB.stats(),
            });
        }).name('database.demo');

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
