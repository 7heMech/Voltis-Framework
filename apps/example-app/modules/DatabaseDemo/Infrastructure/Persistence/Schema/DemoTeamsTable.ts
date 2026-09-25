import { idPrimaryKey, table, text } from 'voltis/database';

/**
 * Declares the query-builder demo's teams table under any physical
 * name — the routes share one canonical table, the console command
 * creates and drops its own copy. `table()` is a declaration the
 * builder types against and emits no DDL; the bootstrap statement
 * below is what the demos run first, until migrations ship.
 */
export function declareDemoTeams<Name extends string>(tableName: Name)
{
    return table(tableName, {
        id: idPrimaryKey(),
        name: text().unique(),
    });
}

/** A demo teams table under any physical name — what a demo users table references. */
export type DemoTeams = ReturnType<typeof declareDemoTeams>;

/**
 * The routes' canonical teams table — the `voltis_scratch_demo*`
 * family the database demos leave behind for inspection.
 */
export const demoTeams = declareDemoTeams('voltis_scratch_demo_qb_teams');

/** Demo bootstrap only: the physical shape behind the declaration, as `create table if not exists`. */
export function demoTeamsCreateStatement(tableName: string): string
{
    return `create table if not exists ${tableName} (`
        + 'id bigint generated always as identity primary key, name text not null unique)';
}
