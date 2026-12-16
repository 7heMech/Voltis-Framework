import { getGlobalDatabaseManager } from "#voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";

/**
 * Returns the default `DatabaseConnection`, or a named one. Pairs
 * with `hash()`, `log()`, and `config()` as a function-style accessor
 * that's convenient inside expressions:
 *
 *   ```ts
 *   const users  = await db().sql`select * from users where active = ${true}`;
 *   const events = await db("analytics").select("select * from events where day = :day", { day });
 *   ```
 *
 * Functionally equivalent to `DB.connection(...)` — pick whichever
 * reads more naturally at the call site.
 */
export function db(connectionName?: string): DatabaseConnection
{
    return getGlobalDatabaseManager().connection(connectionName);
}
