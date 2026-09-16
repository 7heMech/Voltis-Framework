import { integer, now, serial, table, text, timestamptz } from 'voltis/database';

/**
 * Declares the query-builder demo's users table under any physical
 * name (see `DemoTeamsTable.ts` for why). `plan` is a text column
 * refined with `oneOf()` — a literal union in the row type, plain text
 * on the wire — so the executing demos need no enum type; `createdAt`
 * declares its default, which is what makes it optional in an insert.
 */
export function declareDemoUsers<Name extends string>(tableName: Name)
{
    return table(tableName, {
        id: serial().primaryKey(),
        email: text().unique(),
        plan: text().oneOf(['free', 'pro']).default('free'),
        teamId: integer('team_id').nullable(),
        createdAt: timestamptz(3, 'created_at').default(now()),
    });
}

/** The routes' canonical users table. */
export const demoUsers = declareDemoUsers('voltis_scratch_demo_qb_users');

/** Demo bootstrap only: the physical shape behind the declaration, as `create table if not exists`. */
export function demoUsersCreateStatement(tableName: string): string
{
    return `create table if not exists ${tableName} (`
        + 'id serial primary key, email text not null unique, '
        + "plan text not null default 'free' check (plan in ('free', 'pro')), "
        // Precision 3: the server rounds `now()` to the millisecond the
        // primitives carry, so a generated timestamp reads back equal.
        + 'team_id integer, created_at timestamptz(3) not null default now())';
}
