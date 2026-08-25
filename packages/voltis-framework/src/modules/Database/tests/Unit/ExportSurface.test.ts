import { describe, expect, test } from "bun:test";

import * as databaseBarrel from "@voltis/modules/Database/main";
import { DB } from "@voltis/modules/Database/DB";
import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import { db } from "@voltis/modules/Database/Helpers/db";

describe("voltis/database export surface", () => {
    test("the runtime surface is EXACTLY the deliberate public API — additions and leaks both fail here", () => {
        // Type-only exports carry no runtime key; this pins every
        // VALUE the barrel ships. A new export is a public-API
        // decision and must be made here deliberately.
        expect(Object.keys(databaseBarrel).sort()).toEqual([
            "AmbiguousColumnError",
            "BootCheckMode",
            "ConnectionAcquireTimeoutError",
            "ConnectionFailedError",
            "ConnectionLostError",
            "ConnectionSide",
            "DB",
            "DatabaseBootCheckFailedError",
            "DatabaseClosedError",
            "DatabaseConfigInvalidError",
            "DatabaseConfigMissingError",
            "DatabaseConnection",
            "DatabaseError",
            "DatabaseManager",
            "DatabaseNotConfiguredError",
            "EmptyResultError",
            "PoolClosedError",
            "QueryExecutionError",
            "SqlCompilationError",
            "SslMode",
            "UnknownConnectionError",
            "db",
        ]);
    });

    test("the barrel re-exports the SAME classes the framework uses internally — one identity, one prototype chain", () => {
        expect(databaseBarrel.DB).toBe(DB);
        expect(databaseBarrel.db).toBe(db);
        expect(databaseBarrel.DatabaseError).toBe(DatabaseError);

        // A userland `catch (e) { e instanceof DatabaseError }` must
        // match errors thrown by framework internals — identity, not
        // parallel copies of the class.
        expect(new databaseBarrel.EmptyResultError("select 1")).toBeInstanceOf(DatabaseError);
        expect(new databaseBarrel.DatabaseNotConfiguredError()).toBeInstanceOf(databaseBarrel.DatabaseError);
    });

    test("the three as-const unions ship with their exact members", () => {
        expect(databaseBarrel.BootCheckMode).toEqual({ Off: "off", Warn: "warn", Require: "require" });
        expect(databaseBarrel.SslMode).toEqual({
            Disable: "disable",
            Require: "require",
            VerifyCa: "verify-ca",
            VerifyFull: "verify-full",
        });
        expect(databaseBarrel.ConnectionSide).toEqual({ Read: "read", Write: "write" });
    });

    test("internals stay internal — drivers, pools, compilers, the accessor and the framework module never leak", () => {
        for (const internalName of [
            "PostgresDriver",
            "PgClientAdapter",
            "ConnectionPool",
            "PooledConnection",
            "AcquireQueue",
            "RawSqlCompiler",
            "TaggedSqlCompiler",
            "SqlLexer",
            "PostgresDialect",
            "ReadWriteRouter",
            "DatabaseRequestState",
            "DatabaseManagerAccessor",
            "setGlobalDatabaseManager",
            "getGlobalDatabaseManager",
            "DatabaseFrameworkModule",
            "DatabaseBootChecker",
            "DatabaseConfigValidator",
            "ConnectionSideConfigMerger",
        ])
        {
            expect(internalName in databaseBarrel).toBe(false);
        }
    });
});
