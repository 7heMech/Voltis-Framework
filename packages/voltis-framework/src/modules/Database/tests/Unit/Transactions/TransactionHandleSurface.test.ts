import { describe, expect, test } from "bun:test";

import { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { DatabaseTransaction } from "@voltis/modules/Database/Transactions/DatabaseTransaction";
import { ManualDatabaseTransaction } from "@voltis/modules/Database/Transactions/ManualDatabaseTransaction";

/**
 * Connection members that deliberately have NO handle twin: pins and
 * pool introspection are meaningless on one held connection, and the
 * transaction entry points cannot nest as themselves (a nested
 * transaction() composes as a savepoint; the handle's own boundary is
 * savepoint()).
 */
const CONNECTION_ONLY_MEMBER_NAMES: ReadonlySet<string> = new Set([
    "read",
    "write",
    "stats",
    "transaction",
    "beginTransaction",
]);

/**
 * DatabaseConnection prototype members that are internal workflow, not
 * public surface — the same exclusion job DBFacade.test.ts does for
 * the facade sweep; a new private method joins both lists, and a
 * public verb missing from the handle fails this sweep regardless.
 */
const CONNECTION_INTERNAL_MEMBER_NAMES: ReadonlySet<string> = new Set([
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

/** Handle members that exist ONLY on the transaction surface. */
const HANDLE_ONLY_MEMBER_NAMES: ReadonlySet<string> = new Set([
    "connectionName",
    "savepoint",
    "afterCommit",
    "afterRollback",
]);

/** The handle's own internal workflow members. */
const HANDLE_INTERNAL_MEMBER_NAMES: ReadonlySet<string> = new Set([
    "constructor",
    "runForAffectedCount",
    "runReturningRows",
    "executeUserStatement",
]);

function publicMemberNamesOf(prototypeObject: object, internalNames: ReadonlySet<string>): readonly string[]
{
    return Object.keys(Object.getOwnPropertyDescriptors(prototypeObject))
        .filter((memberName) => internalNames.has(memberName) === false);
}

describe("the transaction handle mirrors the connection query surface", () => {
    test("every public connection query member has a handle twin — the mirrored surface cannot drift apart", () => {
        const connectionSurface = publicMemberNamesOf(DatabaseConnection.prototype, CONNECTION_INTERNAL_MEMBER_NAMES)
            .filter((memberName) => CONNECTION_ONLY_MEMBER_NAMES.has(memberName) === false);

        // Anti-vacuous floor: the sweep must actually be seeing the
        // verb surface, not an accidentally empty list.
        expect(connectionSurface.length).toBeGreaterThanOrEqual(18);

        for (const memberName of connectionSurface)
        {
            expect(Reflect.has(DatabaseTransaction.prototype, memberName)).toBe(true);
        }
    });

    test("the inverse direction holds — every handle member is a connection twin, a declared handle-only member, or internal", () => {
        const handleSurface = publicMemberNamesOf(DatabaseTransaction.prototype, HANDLE_INTERNAL_MEMBER_NAMES);
        const connectionMemberNames = new Set(Object.keys(Object.getOwnPropertyDescriptors(DatabaseConnection.prototype)));

        expect(handleSurface.length).toBeGreaterThanOrEqual(18);

        for (const memberName of handleSurface)
        {
            const isMirrored = connectionMemberNames.has(memberName);
            const isHandleOnly = HANDLE_ONLY_MEMBER_NAMES.has(memberName);

            expect(isMirrored || isHandleOnly).toBe(true);
        }
    });

    test("the connection-only members really are absent from the handle — pins, stats, and nested entry points stay off it", () => {
        for (const memberName of CONNECTION_ONLY_MEMBER_NAMES)
        {
            expect(Reflect.has(DatabaseTransaction.prototype, memberName)).toBe(false);
        }
    });

    test("settlement is the manual subclass's addition — commit, rollback and isSettled exist there and ONLY there", () => {
        for (const settlementMemberName of ["commit", "rollback", "isSettled"])
        {
            expect(Reflect.has(ManualDatabaseTransaction.prototype, settlementMemberName)).toBe(true);
            expect(Object.getOwnPropertyDescriptors(DatabaseTransaction.prototype)[settlementMemberName]).toBeUndefined();
        }
    });

    test("the manual handle satisfies the leak net's structural slice", () => {
        // The net holds { connectionName, isSettled, rollback } — the
        // compile-time half is held by the runner's registration call;
        // this pins the runtime members exist on the manual prototype
        // chain.
        expect(Reflect.has(ManualDatabaseTransaction.prototype, "connectionName")).toBe(true);
        expect(Reflect.has(ManualDatabaseTransaction.prototype, "isSettled")).toBe(true);
        expect(Reflect.has(ManualDatabaseTransaction.prototype, "rollback")).toBe(true);
    });

    test("savepoint() and trx.batch() accept NO options — what cannot be honoured cannot be asked for, held at compile time", () => {
        // Compile-time half (held by `bun run typecheck`): the inner
        // function is deliberately never invoked — calling it would run
        // real statements — and its body fails the typecheck the moment
        // either signature gains an options parameter, because each
        // expect-error directive below would then mark a legal call.
        const optionAbsencePins = (transaction: DatabaseTransaction): void =>
        {
            // @ts-expect-error — savepoint() deliberately has no options parameter: a savepoint scope can neither retry nor change the transaction's modes.
            transaction.savepoint(async () => undefined, { retries: 1 });

            // @ts-expect-error — trx.batch() is savepoint-scoped with no options parameter, for the same reason.
            transaction.batch([["select 1"]], { atomic: false });
        };

        // Runtime half: the trivial anchor that keeps the pin visible in
        // the suite — the contract itself lives in the types above.
        expect(optionAbsencePins).toBeInstanceOf(Function);
    });
});
