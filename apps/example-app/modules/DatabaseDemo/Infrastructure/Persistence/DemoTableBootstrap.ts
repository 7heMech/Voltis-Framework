import { db } from 'voltis/database';
import { demoTeams, demoTeamsCreateStatement } from '@modules/DatabaseDemo/Infrastructure/Persistence/Schema/DemoTeamsTable';
import { demoUsers, demoUsersCreateStatement } from '@modules/DatabaseDemo/Infrastructure/Persistence/Schema/DemoUsersTable';

/**
 * Demo bootstrap only — `create table if not exists` keeps the demos
 * copy-paste runnable on an empty database; `table()` declares the
 * shape the builder types against and emits no DDL. Real apps own their
 * schema in migrations, once the framework ships them.
 */
export class DemoTableBootstrap
{
    public static async ensureCreated(): Promise<void>
    {
        await db().statement(demoTeamsCreateStatement(demoTeams.$name));
        await db().statement(demoUsersCreateStatement(demoUsers.$name, demoTeams.$name));
    }
}
