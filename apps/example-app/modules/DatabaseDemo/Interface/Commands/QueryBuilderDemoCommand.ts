import { defineSignature } from 'voltis/console';
import { ChunkBoundary, count, db, excluded } from 'voltis/database';
import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';
import { declareDemoTeams, demoTeamsCreateStatement } from '@modules/DatabaseDemo/Infrastructure/Persistence/Schema/DemoTeamsTable';
import { declareDemoUsers, demoUsersCreateStatement } from '@modules/DatabaseDemo/Infrastructure/Persistence/Schema/DemoUsersTable';

/**
 * Showcase for the query builder from the console channel — the same
 * builder the HTTP routes use, inside the command's own request scope.
 * It declares and creates its OWN copies of the two demo tables so the
 * routes' rows are never touched, runs the tour — a typed join with
 * `dumpDebugSql()` printing the SQL it is about to run, an upsert, a
 * filtered count, a fixed-boundary `chunk()` walk, a `stream()`, a
 * keyset page and a transaction — and drops its tables on the way out.
 *
 *   bun voltis db:query-demo
 */
export class QueryBuilderDemoCommand extends ConsoleCommand
{
    public static override readonly displayName: string = 'QueryBuilderDemoCommand';

    public static readonly signature = defineSignature('db:query-demo');

    public static readonly description =
        'Showcase the query builder: typed reads and writes, dumpDebugSql(), chunk(), stream() and pagination.';

    public async handle(): Promise<number>
    {
        // Declared under the command's own names: a `table()` is a
        // declaration, so the same shape can name any physical table.
        const teams = declareDemoTeams('voltis_scratch_demo_qb_command_teams');
        const users = declareDemoUsers('voltis_scratch_demo_qb_command_users', teams);

        await db().statement(demoTeamsCreateStatement(teams.$name));
        await db().statement(demoUsersCreateStatement(users.$name, teams.$name));

        try
        {
            const [team] = await db().insert(teams).values({ name: 'console' }).returning().get();
            const teamId = team?.id ?? null;

            const insertedCount = await db().insert(users)
                .values(Array.from({ length: 7 }, (_, index) => ({
                    email: `user${index}@example.com`,
                    plan: index % 3 === 0 ? 'pro' : 'free',
                    teamId: teamId,
                })))
                .execute();
            this.io.info(`Inserted ${insertedCount} row(s) from one values() list.`);
            this.io.newline();

            // dumpDebugSql() prints the debug rendering — values inlined,
            // a developer's aid outside the log system (dump() prints the
            // placeholder form with a parameter count) — then the query
            // runs exactly as built. Given a sink, dumpDebugSql() hands
            // over the raw string, so the sink owns the echo: the
            // rendering embeds bound values, which in a real app came from
            // outside this process, and every such echo goes through
            // sanitise().
            this.io.comment('The join, as dumpDebugSql() renders it:');
            const proMembers = await db().from(users)
                .innerJoin(teams, teams.id.eq(users.teamId))
                .select(users.email, teams.name.as('team'))
                .where(users.plan.eq('pro'))
                .orderBy(users.id.asc())
                .dumpDebugSql((sql) => this.io.line(`  ${this.io.sanitise(sql)}`))
                .get();

            for (const member of proMembers)
            {
                this.io.line(`  ${this.io.sanitise(member.email)} — team ${this.io.sanitise(member.team)}`);
            }
            this.io.newline();

            // An upsert: the conflict arm takes the proposed row's plan.
            const [upserted] = await db().insert(users)
                .values({ email: 'user1@example.com', plan: 'pro', teamId: teamId })
                .onConflict(users.email)
                .doUpdate({ set: { plan: excluded(users.plan) } })
                .returning(users.email, users.plan)
                .get();
            this.io.info(`Upserted ${this.io.sanitise(upserted?.email ?? '')} — plan is now ${this.io.sanitise(upserted?.plan ?? '')}.`);

            const proCount = await db().from(users).where(users.plan.eq('pro')).count();
            const perTeam = await db().from(users)
                .innerJoin(teams, teams.id.eq(users.teamId))
                .select(teams.name.as('team'), count().as('members'))
                .groupBy(teams.name)
                .get();
            this.io.info(`${proCount} pro member(s); per team: ${perTeam.map((row) => `${this.io.sanitise(row.team)}=${row.members}`).join(', ')}.`);
            this.io.newline();

            // chunk() walks the table by its primary key in batches;
            // Fixed reads the largest key first, so rows inserted by
            // the consumer during the walk are never visited.
            let batchCount = 0;
            let chunkedRowCount = 0;
            for await (const batch of db().from(users).chunk(3, { boundary: ChunkBoundary.Fixed }))
            {
                batchCount += 1;
                chunkedRowCount += batch.length;
            }
            this.io.info(`chunk(3) walked ${chunkedRowCount} row(s) in ${batchCount} batch(es) under a fixed boundary.`);

            // stream() holds one connection for the whole walk and
            // hands rows back one at a time.
            let streamedRowCount = 0;
            for await (const user of db().from(users).orderBy(users.id.asc()).stream({ batchSize: 2 }))
            {
                streamedRowCount += 1;
                void user;
            }
            this.io.info(`stream() pulled ${streamedRowCount} row(s) in batches of 2.`);

            // Keyset pagination, the options form — no request in a
            // console command: the cursor carries the ordering values,
            // encrypted by default. A page knows its own count and size.
            const firstPage = await db().from(users).orderBy(users.id.asc()).paginate({ size: 3 });
            const secondPage = firstPage.nextCursor === null
                ? null
                : await db().from(users).orderBy(users.id.asc()).paginate({ size: 3, after: firstPage.nextCursor });
            this.io.info(
                `paginate(): page one holds ${firstPage.count} of a size-${firstPage.size} page, `
                + `page two ${secondPage === null ? 'does not exist' : (secondPage.isEmpty() ? 'is empty' : `holds ${secondPage.count} row(s)`)}.`
            );
            this.io.newline();

            // Builders inside a transaction run on its one connection —
            // and the ambient db() inside the callback joins it too.
            const demoted = await db().transaction(async (trx) =>
            {
                const rows = await trx.update(users)
                    .set({ plan: 'free' })
                    .where(users.plan.eq('pro'))
                    .returning(users.email)
                    .get();

                return rows.length;
            });
            this.io.info(`A transaction demoted ${demoted} pro member(s) to free and committed.`);
        }
        finally
        {
            // Users first: its team_id references the teams table.
            await db().statement(`drop table if exists ${users.$name}`);
            await db().statement(`drop table if exists ${teams.$name}`);
            this.io.newline();
            this.io.info('Scratch tables dropped — the demo leaves only its output.');
        }

        const poolStats = db().stats();
        this.io.info(
            `Pool after the demo: size ${poolStats.write.size}, `
            + `${poolStats.write.acquiredTotal} acquisition(s), ${poolStats.write.createdTotal} connection(s) created.`
        );

        return 0;
    }
}
