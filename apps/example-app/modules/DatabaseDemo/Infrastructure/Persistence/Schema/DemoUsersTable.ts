import { foreignId, idPrimaryKey, now, table, text, timestamptz } from 'voltis/database';
import { demoTeams } from './DemoTeamsTable';
import type { DemoTeams } from './DemoTeamsTable';

/**
 * Declares the query-builder demo's users table under any physical
 * name (see `DemoTeamsTable.ts` for why), paired with the teams table
 * its `teamId` references — a `foreignId()`, the same 64-bit type as
 * the teams key. `plan` is a text column refined with `oneOf()` — a
 * literal union in the row type, plain text on the wire — so the
 * executing demos need no enum type; `createdAt` declares its default,
 * which is what makes it optional in an insert.
 */
export function declareDemoUsers<Name extends string>(tableName: Name, teams: DemoTeams)
{
    return table(tableName, {
        id: idPrimaryKey(),
        email: text().unique(),
        plan: text().oneOf(['free', 'pro']).default('free'),
        teamId: foreignId(() => teams.id).nullable(),
        createdAt: timestamptz(3).default(now()),
    });
}

/** The routes' canonical users table. */
export const demoUsers = declareDemoUsers('voltis_scratch_demo_qb_users', demoTeams);

/** Demo bootstrap only: the physical shape behind the declaration, as `create table if not exists`. */
export function demoUsersCreateStatement(tableName: string, teamsTableName: string): string
{
    return `create table if not exists ${tableName} (`
        + 'id bigint generated always as identity primary key, email text not null unique, '
        + "plan text not null default 'free' check (plan in ('free', 'pro')), "
        + `team_id bigint references ${teamsTableName} (id), `
        // Precision 3: the server rounds `now()` to the millisecond the
        // primitives carry, so a generated timestamp reads back equal.
        + 'created_at timestamptz(3) not null default now())';
}
