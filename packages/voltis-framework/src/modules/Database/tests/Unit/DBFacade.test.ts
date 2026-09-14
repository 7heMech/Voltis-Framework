import { afterEach, describe, expect, test } from "bun:test";

import { DB } from "@voltis/modules/Database/DB";
import { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { GlobalServiceNotBoundError } from "@voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { IdentifierFragment } from "@voltis/modules/Database/Sql/IdentifierFragment";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { teams } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { resetGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

const SINGLE_ENTRY_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
    },
};

type FacadeHarness = {
    readonly manager: DatabaseManager;
    readonly builtConnections: FakeDriverConnection[];
    statements(): readonly string[];
};

function buildFacadeHarness(): FacadeHarness
{
    const builtConnections: FakeDriverConnection[] = [];
    const driver = new FakeDriver({
        configureNewConnection: (fakeConnection) =>
        {
            fakeConnection.scriptDefaultResult({ rows: [{ answer: 1 }], affectedCount: 1 });
            builtConnections.push(fakeConnection);
        },
    });

    const manager = new DatabaseManager(SINGLE_ENTRY_CONFIG, createTestServiceContainer(), "fallback-app", driver, makePaginationSettings());

    return {
        manager,
        builtConnections,
        statements: (): readonly string[] =>
            builtConnections.flatMap(
                (fakeConnection) => fakeConnection.executedStatements.map((statement) => statement.text)
            ),
    };
}

/**
 * Prototype members that are deliberately NOT part of the public
 * query surface, so the completeness sweep below can treat everything
 * else as facade-required. A new private method added to
 * `DatabaseConnection` must be listed here — a deliberate, visible
 * step — while a new PUBLIC verb fails the sweep until `DB` grows its
 * static twin.
 */
const INTERNAL_PROTOTYPE_MEMBER_NAMES: ReadonlySet<string> = new Set([
    "constructor",
    "buildPinnedView",
    "runWriteForAffectedCount",
    "runWriteReturningRows",
    "runRouted",
    "runOnSide",
    "runStatementsSequentially",
    "runNonAtomicBatch",
    "assertNoTransactionOptionsOnNonAtomicBatch",
    "poolForSide",
    "reportSlowQueryIfOverThreshold",
]);

describe("DB facade", () => {
    afterEach(() =>
    {
        resetGlobalDatabaseManager();
    });

    describe("binding", () => {
        test("bind() and current() round-trip the manager by identity", () => {
            const { manager } = buildFacadeHarness();

            DB.bind(manager);

            expect(DB.current()).toBe(manager);
        });

        test("every static re-reads the bound manager PER CALL — a rebind redirects the very next call", async () => {
            const firstHarness = buildFacadeHarness();
            const secondHarness = buildFacadeHarness();

            DB.bind(firstHarness.manager);
            await DB.select("select via the first manager");

            DB.bind(secondHarness.manager);
            await DB.select("select via the second manager");

            expect(firstHarness.statements()).toEqual(["select via the first manager"]);
            expect(secondHarness.statements()).toEqual(["select via the second manager"]);
        });

        test("unbound use fails loud with the boot hint — never a silent default connection", () => {
            let observedFailure: unknown = null;

            try
            {
                DB.connection();
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(GlobalServiceNotBoundError);
            expect((observedFailure as Error).message).toContain("DB.* / db() / DatabaseManager");
            expect((observedFailure as Error).message).toContain("config/database.ts");
        });
    });

    describe("delegation to the default connection", () => {
        test("connection() hands out the manager's cached connections — default and named alike", () => {
            const { manager } = buildFacadeHarness();
            DB.bind(manager);

            expect(DB.connection()).toBe(manager.connection());
            expect(DB.connection("primary")).toBe(manager.connection("primary"));
        });

        test("the read and write getters are the default connection's pinned views", () => {
            const { manager } = buildFacadeHarness();
            DB.bind(manager);

            expect(DB.read).toBe(manager.connection().read);
            expect(DB.write).toBe(manager.connection().write);
        });

        test("verbs, the tagged template, identifier() and stats() all reach the default connection", async () => {
            const harness = buildFacadeHarness();
            DB.bind(harness.manager);

            await DB.insert("insert a row");
            await DB.sql`select tagged ${7}`;
            await DB.statement("run a statement");

            expect(harness.statements()).toEqual([
                "insert a row",
                "select tagged $1",
                "run a statement",
            ]);
            expect(DB.identifier("user.email")).toBeInstanceOf(IdentifierFragment);
            expect(DB.stats().write.acquiredTotal).toBe(3);
        });

        test("the builder entry points build on the default connection — a facade builder is the connection's own", () => {
            const { manager } = buildFacadeHarness();

            DB.bind(manager);

            // Same table, same connection: the compiled statements
            // agree, which is what "the facade delegates" means for a
            // surface that returns a builder rather than a promise.
            expect(DB.from(teams).toSql()).toEqual(manager.connection().from(teams).toSql());
            expect(DB.insert(teams).values({ name: "core" }).toSql())
                .toEqual(manager.connection().insert(teams).values({ name: "core" }).toSql());
            expect(DB.truncate(teams).toSql()).toEqual(manager.connection().truncate(teams).toSql());
        });
    });

    describe("minification safety", () => {
        test("the facade carries its displayName", () => {
            expect(DB.displayName).toBe("DB");
        });
    });

    describe("completeness — the facade never falls behind the connection surface", () => {
        test("every public DatabaseConnection member has a DB counterpart, and every delegating DB static has a real prototype twin", () => {
            const prototypeDescriptors = Object.getOwnPropertyDescriptors(DatabaseConnection.prototype);
            const publicSurfaceNames = Object.keys(prototypeDescriptors).filter(
                (memberName) => INTERNAL_PROTOTYPE_MEMBER_NAMES.has(memberName) === false
            );

            // Anti-vacuous floor: the sweep must actually be seeing
            // the verb surface, not an accidentally empty list.
            expect(publicSurfaceNames.length).toBeGreaterThanOrEqual(19);

            for (const memberName of publicSurfaceNames)
            {
                expect(Reflect.has(DB, memberName)).toBe(true);
            }

            // The inverse direction: every delegating static on DB
            // names a real member of the connection surface, so the
            // facade cannot drift ahead of it either. bind/current/
            // connection are facade-plumbing, not delegation.
            const facadeOnlyNames = new Set(["bind", "current", "connection"]);
            const staticNames = Object.keys(Object.getOwnPropertyDescriptors(DB)).filter(
                (staticName) =>
                    ["length", "name", "prototype", "displayName"].includes(staticName) === false
                    && facadeOnlyNames.has(staticName) === false
            );

            for (const staticName of staticNames)
            {
                expect(publicSurfaceNames).toContain(staticName);
            }
        });
    });
});
