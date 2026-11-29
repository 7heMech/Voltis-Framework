import type { Router } from 'voltis/http';
import type { Cursor } from 'voltis/pagination';
import { InvalidCursorException } from 'voltis/pagination';
import { Clock } from 'voltis/datetime';
import { HttpGroup } from 'voltis/http';
import {
    DB, InvalidCursorError, IsolationLevel, QueryExecutionError, count, db, excluded, mergeAction, text, valuesSource,
} from 'voltis/database';
import { DemoTableBootstrap } from '@modules/DatabaseDemo/Infrastructure/Persistence/DemoTableBootstrap';
import { demoTeams } from '@modules/DatabaseDemo/Infrastructure/Persistence/Schema/DemoTeamsTable';
import { demoUsers } from '@modules/DatabaseDemo/Infrastructure/Persistence/Schema/DemoUsersTable';
import { DemoUserController } from '@modules/DatabaseDemo/Interface/Controllers/DemoUserController';
import { DemoUserResource } from '@modules/DatabaseDemo/Interface/Resources/DemoUserResource';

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
 *
 * The `/database/query-builder` group is the typed query builder over
 * the two demo tables declared in `Infrastructure/Persistence/Schema/`:
 *
 * - `GET /database/query-builder/compile` is SOCKET-FREE — it builds a
 *   joined read and an upsert from the boot-time declarations and
 *   returns their compiled forms, then proves cursor decode by handing
 *   `paginate()` a string that is not a cursor. The minified build
 *   smoke test asserts on it.
 * - `GET /database/query-builder` is the read tour — joins, a filtered
 *   count, grouping and `first()`.
 * - `POST /database/query-builder` is the write tour — an upsert with
 *   `excluded()`, a `merge` over a typed `VALUES` source reporting
 *   `mergeAction()`, and an update with `returning()`.
 * - `GET /database/query-builder/stream` pulls three rows from a
 *   `stream()` and breaks out, showing the connection released.
 * - `GET /database/query-builder/page` is keyset pagination: a page of
 *   two, and `?after=<cursor>` for the next.
 *
 * The `/database/repository` group is the same tables through a tier-1
 * repository, `DemoUserRepository`, injected into `DemoUserController`:
 *
 * - `GET /database/repository` lists every user with their team loaded
 *   by `with()`, shaped by a resource typed to that loaded shape.
 * - `GET /database/repository/teams/:team` filters by the relation with
 *   `whereHas()` — `platform` once the write tour above has run.
 * - `POST /database/repository` makes a new user, stages it, and the
 *   controller's `this.commit()` writes it.
 *
 * Every route here answers JSON and is driven with `curl`, so they sit
 * in the API group, which has no session: the web group's CSRF check
 * would refuse a `POST` that `curl` sends with no token.
 */
export function registerDatabaseDemoRoutes(router: Router): void
{
    registerDirectSqlRoutes(router);
    registerQueryBuilderRoutes(router);
    registerRepositoryRoutes(router);
}

/** The direct-SQL surface: verbs, tagged templates, transactions and the socket-free wiring report. */
function registerDirectSqlRoutes(router: Router): void
{
    router.group({ prefix: '/database', middleware: [HttpGroup.Api] }, (group) =>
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
                + '(id bigint generated always as identity primary key, note text not null, created_at timestamptz(3) not null default now())'
            );

            // A write with RETURNING, using named parameters — the house
            // default style. `returning *` is appended when the statement
            // has no returning clause of its own. The id is an int8
            // identity, so raw SQL hands it back as a string — exact at
            // any size.
            const [insertedRow] = await db().insertReturning<{ id: string; note: string }>(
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
                + '(id bigint generated always as identity primary key, note text not null, created_at timestamptz(3) not null default now())'
            );

            // 1. COMMIT — the callback's return value passes through.
            //    Ambient participation: db() inside the callback joins
            //    the SAME transaction as the trx handle, no threading.
            const committedRow = await db().transaction(async (trx) =>
            {
                const [insertedRow] = await trx.sql<{ id: string; note: string }>`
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

/** The typed query builder over the two demo declarations. */
function registerQueryBuilderRoutes(router: Router): void
{
    router.group({ prefix: '/database/query-builder', middleware: [HttpGroup.Api] }, (group) =>
    {
        // Opens NO socket. The declarations are evaluated at module load,
        // the statements compile in-process, and the cursor decode runs
        // — and fails loud — before the paginator would ever acquire a
        // connection. That is what the minified build smoke test needs:
        // the schema DSL, the grammar, the container-resolved cursor
        // codec and the error class, all post-mangle, with no server.
        group.get('/compile', async (context) =>
        {
            const read = db().from(demoUsers)
                .leftJoin(demoTeams, demoTeams.id.eq(demoUsers.teamId))
                .select(demoUsers.id, demoUsers.email, demoTeams.name.as('team'))
                .where(demoUsers.plan.eq('pro'))
                .orderBy(demoUsers.createdAt.desc())
                .limit(5);

            const upsert = db().insert(demoUsers)
                .values({ email: 'ada@example.com', plan: 'pro' })
                .onConflict(demoUsers.email)
                .doUpdate({ set: { plan: excluded(demoUsers.plan) } });

            // A cursor is a branded string minted by paginate(); a bare
            // string forced past the brand is exactly what a tampered or
            // foreign cursor looks like at runtime, and decode refuses it.
            let cursorRejection: string | null = null;
            try
            {
                await db().from(demoUsers).orderBy(demoUsers.id.asc()).paginate({ size: 5, after: 'not-a-cursor' as Cursor });
            }
            catch (thrown)
            {
                cursorRejection = thrown instanceof InvalidCursorError ? thrown.code : 'unexpected failure class';
            }

            // The request form on a foreign cursor the probe is asked with
            // (`?after=`): the reader runs, the codec refuses, and the
            // refusal is translated to the client-facing class with the
            // codec's own error as its cause — post-mangle, still with no
            // socket. Asked without ?after=, the probe reports null here.
            let requestCursorRejection: { statusCode: number; code: string; cause: string | null } | string | null = null;
            if (context.request.query.filled('after'))
            {
                try
                {
                    await db().from(demoUsers).orderBy(demoUsers.id.asc()).paginate(context.request, { defaultSize: 5 });
                }
                catch (thrown)
                {
                    requestCursorRejection = thrown instanceof InvalidCursorException
                        ? {
                            statusCode: thrown.statusCode,
                            code: thrown.code,
                            cause: thrown.cause instanceof InvalidCursorError ? thrown.cause.code : null,
                        }
                        : 'unexpected failure class';
                }
            }

            return context.response.json({
                declarations: {
                    users: { table: demoUsers.$name, columns: demoUsers.$columns.map((column) => column.$column) },
                    teams: { table: demoTeams.$name, columns: demoTeams.$columns.map((column) => column.$column) },
                },
                read: read.toSql(),
                upsert: upsert.toSql(),
                cursorRejection: cursorRejection,
                requestCursorRejection: requestCursorRejection,
            });
        }).name('database.queryBuilder.compile');

        // The read tour — safe method, reads only (the bootstrap DDL is
        // idempotent). Seed rows with the POST below first.
        group.get('/', async (context) =>
        {
            await DemoTableBootstrap.ensureCreated();

            const members = await db().from(demoUsers)
                .leftJoin(demoTeams, demoTeams.id.eq(demoUsers.teamId))
                .select(demoUsers.id, demoUsers.email, demoUsers.plan, demoTeams.name.as('team'))
                .orderBy(demoUsers.id.asc())
                .limit(10)
                .get();

            const proCount = await db().from(demoUsers).where(demoUsers.plan.eq('pro')).count();

            const perTeam = await db().from(demoUsers)
                .innerJoin(demoTeams, demoTeams.id.eq(demoUsers.teamId))
                .select(demoTeams.name.as('team'), count().as('members'))
                .groupBy(demoTeams.name)
                .orderBy(demoTeams.name.asc())
                .get();

            const newest = await db().from(demoUsers).orderBy(demoUsers.createdAt.desc(), demoUsers.id.desc()).first();

            return context.response.json({
                members: members,
                proCount: proCount,
                perTeam: perTeam,
                newest: newest,
                poolStats: DB.stats(),
            });
        }).name('database.queryBuilder.read');

        // The write tour, on POST:
        //
        //   curl -X POST http://localhost:8080/database/query-builder
        group.post('/', async (context) =>
        {
            await DemoTableBootstrap.ensureCreated();

            // An upsert whose conflict arm keeps the row — `returning()`
            // then reports the existing row on a repeat run.
            const [team] = await db().insert(demoTeams)
                .values({ name: 'platform' })
                .onConflict(demoTeams.name)
                .doUpdate({ set: { name: excluded(demoTeams.name) } })
                .returning()
                .get();

            // Many rows in one statement; `excluded()` carries the
            // proposed row's values into the conflict arm.
            const upserted = await db().insert(demoUsers)
                .values([
                    { email: 'ada@example.com', plan: 'pro', teamId: team?.id ?? null },
                    { email: 'grace@example.com', teamId: team?.id ?? null },
                ])
                .onConflict(demoUsers.email)
                .doUpdateFromExcluded(demoUsers.plan, demoUsers.teamId)
                .returning(demoUsers.id, demoUsers.email, demoUsers.plan)
                .get();

            // A merge over a typed VALUES source: matched rows update,
            // unmatched rows insert, and `mergeAction()` says which.
            const incoming = valuesSource('incoming', { email: text(), plan: text().oneOf(['free', 'pro']) }, [
                { email: 'grace@example.com', plan: 'pro' },
                { email: 'linus@example.com', plan: 'free' },
            ]);
            const merged = await db().merge(demoUsers)
                .using(incoming, demoUsers.email.eq(incoming.email))
                .whenMatched().thenUpdate({ plan: incoming.plan })
                .whenNotMatched().thenInsert({ email: incoming.email, plan: incoming.plan })
                .returning(mergeAction().as('action'), demoUsers.email)
                .get();

            const updated = await db().update(demoUsers)
                .set({ teamId: team?.id ?? null })
                .where(demoUsers.teamId.isNull())
                .returning(demoUsers.email, demoUsers.teamId)
                .get();

            return context.response.json({
                team: team,
                upserted: upserted,
                merged: merged,
                updated: updated,
                poolStats: DB.stats(),
            });
        }).name('database.queryBuilder.write');

        // A stream holds its connection between pulls; breaking out of
        // the loop closes the cursor and releases it — the pool stats
        // in the response show it back.
        group.get('/stream', async (context) =>
        {
            await DemoTableBootstrap.ensureCreated();

            const stream = db().from(demoUsers).orderBy(demoUsers.id.asc()).stream({ batchSize: 2 });
            const emails: string[] = [];
            let stoppedEarly = false;

            for await (const user of stream)
            {
                emails.push(user.email);

                if (emails.length === 3)
                {
                    stoppedEarly = true;
                    break;
                }
            }

            return context.response.json({
                streamed: emails.length,
                stoppedEarly: stoppedEarly,
                emails: emails,
                streamOpenAfterBreak: stream.isOpen,
                poolStats: DB.stats(),
            });
        }).name('database.queryBuilder.stream');

        // Keyset pagination read from the request — a page of two unless
        // ?size= says otherwise (up to the app's maxSize), and ?after= /
        // ?before= to walk: follow `links.next`. The response is the page's own
        // envelope, { data, meta, links }. A cursor that is not one of
        // ours (or belongs to another query) is the framework's own 400
        // `invalid_cursor` — JSON when the client accepts JSON — with no
        // handler written here.
        group.get('/page', async (context) =>
        {
            await DemoTableBootstrap.ensureCreated();

            const page = await db().from(demoUsers)
                .orderBy(demoUsers.id.asc())
                .paginate(context.request, { defaultSize: 2 });

            return context.response.json(page);
        }).name('database.queryBuilder.page');

        // The numbered form — ?page= and ?size= read from the request,
        // the total counted for lastPage, and every link (first,
        // previous, next, last) written from the request. The rows are
        // shaped by a resource on their way out: DemoUserResource.page()
        // maps them and keeps the meta and links exactly as the paginator
        // built them.
        group.get('/offset-page', async (context) =>
        {
            await DemoTableBootstrap.ensureCreated();

            const page = await db().from(demoUsers)
                .orderBy(demoUsers.id.asc())
                .paginateByOffset(context.request, { defaultSize: 2, withTotal: true });

            return context.response.json(DemoUserResource.page(page));
        }).name('database.queryBuilder.offsetPage');
    });
}

/** The same demo tables through a tier-1 repository, injected into a controller. */
function registerRepositoryRoutes(router: Router): void
{
    router.group({ prefix: '/database/repository', middleware: [HttpGroup.Api] }, (group) =>
    {
        group.get('/', DemoUserController.index).name('database.repository.index');
        group.get('/teams/:team', DemoUserController.onTeam).name('database.repository.onTeam');
        group.post('/', DemoUserController.store).name('database.repository.store');
    });
}
