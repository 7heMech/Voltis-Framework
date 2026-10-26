import { defineSignature } from 'voltis/console';
import { QueryExecutionError, db } from 'voltis/database';
import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';

/**
 * Showcase for the database surface from the console channel — the
 * same db() helper the HTTP routes use, running inside the command's
 * own request scope. One demo per verb family: a scalar read, DDL via
 * statement(), a named-parameter insert, a tagged-template read, a
 * transaction whose savepoint() recovers from a deliberate failure,
 * and the pool statistics; the command's scratch table is dropped on
 * the way out so the demo leaves only its output.
 *
 * (This app's dev config is a single pool, so sticky read-your-writes
 * has nothing to route between here — it becomes observable once a
 * connection declares a read side.)
 *
 *   bun voltis db:demo
 */
export class DatabaseDemoCommand extends ConsoleCommand
{
    public static override readonly displayName: string = 'DatabaseDemoCommand';

    public static readonly signature = defineSignature('db:demo');

    public static readonly description =
        'Showcase the database surface: verbs, tagged templates, transactions and pool stats.';

    public async handle(): Promise<number>
    {
        // Server strings pass through io.sanitise at the render site —
        // anything echoed from outside the process always does.
        const version = await db().scalar<string>('select version()');
        this.io.info(`Connected — ${this.io.sanitise(version)}`);
        this.io.newline();

        await db().statement(
            'create table if not exists voltis_scratch_demo_command '
            + '(id bigint generated always as identity primary key, label text not null)'
        );

        const insertedCount = await db().insert(
            'insert into voltis_scratch_demo_command (label) values (:first), (:second)',
            { first: 'named parameters are the house style', second: 'positional $1 stays fully supported' }
        );
        this.io.info(`Inserted ${insertedCount} row(s) with named parameters.`);

        // The id is an int8 identity, so raw SQL hands it back as a
        // string — exact at any size.
        const rows = await db().sql<{ id: string; label: string }>`
            select id, label from voltis_scratch_demo_command order by id
        `;

        for (const row of rows)
        {
            this.io.line(`  #${row.id} — ${this.io.sanitise(row.label)}`);
        }

        this.io.newline();

        // Transactions on the console channel: commit on return,
        // ambient participation for db() inside the callback, and a
        // savepoint() scope recovering from a deliberate failure while
        // the outer transaction stays healthy.
        const savepointRecovered = await db().transaction(async (trx) =>
        {
            await trx.insert(
                'insert into voltis_scratch_demo_command (label) values (:label)',
                { label: 'inserted inside a committed transaction' }
            );

            let recoveredFromInnerFailure = false;
            try
            {
                await trx.savepoint(async () =>
                {
                    await trx.statement('select 1/0');
                });
            }
            catch (savepointFailure)
            {
                recoveredFromInnerFailure = savepointFailure instanceof QueryExecutionError;
            }

            return recoveredFromInnerFailure;
        });
        this.io.info(
            `Transaction committed; savepoint() recovered from a deliberate inner failure: ${savepointRecovered}.`
        );
        this.io.newline();

        const droppedCount = await db().statement('drop table voltis_scratch_demo_command');
        this.io.info(
            `Scratch table dropped — statement() reported ${droppedCount === null ? 'no count (DDL)' : droppedCount}.`
        );

        const poolStats = db().stats();
        this.io.info(
            `Pool after the demo: size ${poolStats.write.size}, `
            + `${poolStats.write.acquiredTotal} acquisition(s), ${poolStats.write.createdTotal} connection(s) created.`
        );

        return 0;
    }
}
