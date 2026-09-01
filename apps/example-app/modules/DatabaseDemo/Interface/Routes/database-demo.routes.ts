import type { Router } from 'voltis/http';
import { Clock } from 'voltis/datetime';
import { HttpGroup } from 'voltis/http';
import { DB, IsolationLevel, QueryExecutionError, db } from 'voltis/database';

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
 * - `POST /database/transaction` is the transactions tour — commit on
 *   return, rollback on throw, a savepoint() recovery, and a
 *   retries-enabled serialisable transaction, each reporting what it
 *   proved.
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

        // The transactions tour, on POST — every demonstration here
        // mutates. Four proofs in one response:
        //
        //   curl -X POST http://localhost:8080/database/transaction
        group.post('/transaction', async (context) =>
        {
            await db().statement(
                'create table if not exists voltis_scratch_demo '
                + '(id serial primary key, note text not null, created_at timestamptz not null default now())'
            );

            // 1. COMMIT — the callback's return value passes through.
            //    Ambient participation: db() inside the callback joins
            //    the SAME transaction as the trx handle, no threading.
            const committedRow = await db().transaction(async (trx) =>
            {
                const [insertedRow] = await trx.sql<{ id: number; note: string }>`
                    insert into voltis_scratch_demo (note)
                    values (${'committed inside db().transaction()'})
                    returning id, note
                `;

                return insertedRow;
            });

            // 2. ROLLBACK — a throw undoes everything inside the span;
            //    the count below proves the row never survived.
            let rollbackMessage = '';
            try
            {
                await db().transaction(async () =>
                {
                    await db().insert(
                        'insert into voltis_scratch_demo (note) values (:note)',
                        { note: 'this row rolls back' }
                    );
                    throw new Error('demo rollback — nothing above survives');
                });
            }
            catch (thrown)
            {
                rollbackMessage = thrown instanceof Error ? thrown.message : String(thrown);
            }
            const rolledBackRowCount = await db().scalar<string>(
                "select count(*) from voltis_scratch_demo where note = 'this row rolls back'"
            );

            // 3. savepoint() — the sanctioned catch-and-continue: the
            //    inner failure costs exactly the inner work, and the
            //    outer transaction commits healthy around it.
            const savepointReport = await db().transaction(async (trx) =>
            {
                await trx.insert(
                    'insert into voltis_scratch_demo (note) values (:note)',
                    { note: 'outer work survives the savepoint recovery' }
                );

                let innerFailureSqlState = 'none';
                try
                {
                    await trx.savepoint(async () =>
                    {
                        await trx.statement('select 1/0');
                    });
                }
                catch (savepointFailure)
                {
                    innerFailureSqlState = savepointFailure instanceof QueryExecutionError
                        ? String(savepointFailure.sqlState)
                        : 'unexpected failure class';
                }

                await trx.insert(
                    'insert into voltis_scratch_demo (note) values (:note)',
                    { note: 'inserted after the savepoint rolled back' }
                );

                return { innerFailureSqlState: innerFailureSqlState };
            });

            // 4. The retries option — a serialisable transaction with
            //    automatic class-40 re-runs armed. Conflict-free here,
            //    so this proves the option validates and the
            //    transaction begins serialisable; the retry loop
            //    itself engages only under a real class-40 conflict
            //    (a deadlock, or a serialisation failure from a
            //    concurrent serialisable transaction).
            const retriedValue = await db().transaction(
                async (trx) => await trx.scalar<string>("select 'serialisable with retries armed'"),
                { isolation: IsolationLevel.Serializable, retries: 3 }
            );

            return context.response.json({
                committed: committedRow,
                rollback: { message: rollbackMessage, survivingRows: Number(rolledBackRowCount) },
                savepoint: savepointReport,
                retriesArmed: retriedValue,
                poolStats: DB.stats(),
            });
        }).name('database.transaction');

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
