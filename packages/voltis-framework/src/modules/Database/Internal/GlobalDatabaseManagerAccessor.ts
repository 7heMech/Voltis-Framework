import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import type { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";

/**
 * Global slot for the `DatabaseManager` singleton owned by the
 * Database module — see {@link GlobalServiceSlot} for the
 * cross-bundle `Symbol.for` rationale every accessor shares.
 *
 * No lazy-init fallback: the manager requires the validated
 * `database.*` config tree to know its connections, and that tree is
 * not available until config loading has finished. Reading the
 * accessor before `DatabaseFrameworkModule.register` has bound a
 * manager fails loud — the alternative would be inventing connection
 * settings, which is exactly the kind of silent misdirection the
 * framework is built to prevent.
 */
const databaseManagerSlot = new GlobalServiceSlot<DatabaseManager>({
    slotKey: "voltis.framework.GlobalDatabaseManagerAccessor.slot",
    serviceLabel: "DB.* / db() / DatabaseManager",
    bootHint:
        "was used before the Database module finished its boot. " +
        "Ensure the Application has been instantiated (and 'config/database.ts' exists) " +
        "before reading any DB.* method or calling db().",
});

export function setGlobalDatabaseManager(manager: DatabaseManager): void
{
    databaseManagerSlot.bind(manager);
}

export function getGlobalDatabaseManager(): DatabaseManager
{
    return databaseManagerSlot.get();
}

export function hasGlobalDatabaseManager(): boolean
{
    return databaseManagerSlot.isBound();
}

export function resetGlobalDatabaseManager(): void
{
    databaseManagerSlot.reset();
}
