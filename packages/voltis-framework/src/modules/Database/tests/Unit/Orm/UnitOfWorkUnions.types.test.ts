import { describe, expect, test } from "bun:test";

import { ImmutableColumnChangedError } from "@voltis/modules/Database/Errors/ImmutableColumnChangedError";
import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { UpsertRaceError } from "@voltis/modules/Database/Errors/UpsertRaceError";
import type { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
import type {
    CommitSpansConnectionsReason,
    ImmutableColumnKind,
    StaleEntityReason,
    UnitOfWorkOperation,
    UnitOfWorkUnavailableReason,
    UntrackedRowReason,
    UpsertOperation,
} from "@voltis/modules/Database/main";
import type { KeyFinderOperation } from "@voltis/modules/Database/Orm/Types/KeyFinderOperation";
import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";
import type { Equal, Expect } from "@voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * The unit of work's type-only unions, member for member, nameable from
 * `voltis/database`: the operations a refusal names and the reasons and
 * kinds its errors carry, so a handler can branch on them exhaustively.
 * An operation is named with its parentheses, a read is not a staging
 * verb, and a value outside its union does not compile.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * reads the fields the types describe.
 */

function unionsHoldTheirMembers(): void
{
    type _UnionMembers = [
        Expect<Equal<KeyFinderOperation, "find()" | "findOrFail()" | "findMany()">>,
        Expect<Equal<UpsertOperation, "firstOrCreate()" | "updateOrCreate()">>,
        Expect<Equal<
            RepositoryReadOperation,
            | KeyFinderOperation
            | "all()"
            | "get()"
            | "first()"
            | "firstOrFail()"
            | "paginate()"
            | "paginateByOffset()"
            | "chunk()"
            | "load()"
            | UpsertOperation
        >>,
        Expect<Equal<
            UnitOfWorkOperation,
            | "stage()"
            | "remove()"
            | "hardDelete()"
            | "restore()"
            | "unstage()"
            | "afterCommit()"
            | "commit()"
            | "discard()"
            | "clear()"
            | "transactional()"
            | "versionOf()"
            | "expectVersion()"
            | RepositoryReadOperation
        >>,
        Expect<Equal<UnitOfWorkUnavailableReason, "no-scope" | "scope-ended">>,
        Expect<Equal<
            UntrackedRowReason,
            | "not-request-owned"
            | "value-of-another-object"
            | "carries-generated-key"
            | "other-table"
            | "tracked-elsewhere"
            | "part-owned-elsewhere"
            | "primary-key-collision"
            | "not-tracked"
            | "deleted-by-commit"
            | "row-written-twice"
        >>,
        Expect<Equal<StaleEntityReason, "update-affected-no-row" | "expected-version-mismatch">>,
        Expect<Equal<CommitSpansConnectionsReason, "staged-writes" | "ambient-transaction">>,
        Expect<Equal<ImmutableColumnKind, "primary-key" | "generated" | "version">>,
    ];

    // Each error carries its union, never a wider string, so a check of its
    // field is exhaustive.
    type _ErrorFields = [
        Expect<Equal<UnitOfWorkUnavailableError["reason"], UnitOfWorkUnavailableReason>>,
        Expect<Equal<UnitOfWorkUnavailableError["operation"], UnitOfWorkOperation>>,
        Expect<Equal<UntrackedRowError["reason"], UntrackedRowReason>>,
        Expect<Equal<UntrackedRowError["otherTableName"], string | null>>,
        Expect<Equal<StaleEntityError["reason"], StaleEntityReason>>,
        Expect<Equal<CommitSpansConnectionsError["reason"], CommitSpansConnectionsReason>>,
        Expect<Equal<ImmutableColumnChangedError["columnKind"], ImmutableColumnKind>>,
        Expect<Equal<ImmutableColumnChangedError["isNewObject"], boolean>>,
        Expect<Equal<UpsertRaceError["operation"], UpsertOperation>>,
    ];

    const pinnedMembers: _UnionMembers | null = null;
    const pinnedFields: _ErrorFields | null = null;

    void pinnedMembers;
    void pinnedFields;
}

function operationsOutsideTheirUnionsDoNotCompile(): void
{
    // @ts-expect-error — an operation is named with its parentheses
    void ("stage" satisfies UnitOfWorkOperation);

    // @ts-expect-error — no operation of the unit of work is called flush()
    void ("flush()" satisfies UnitOfWorkOperation);

    // @ts-expect-error — a staging verb is not a read
    void ("stage()" satisfies RepositoryReadOperation);

    // @ts-expect-error — a key finder is not an upsert
    void ("find()" satisfies UpsertOperation);

    // @ts-expect-error — a refusal names an operation of the unit of work
    void new UnitOfWorkUnavailableError("no-scope", "save()");

    // @ts-expect-error — the reasons are a closed list
    void new UntrackedRowError("missing", "notes", null);

    // @ts-expect-error — an upsert race names an upsert
    void new UpsertRaceError("find()", "notes");

    // @ts-expect-error — a new object is refused for its version alone
    void new ImmutableColumnChangedError("notes", null, "id", "primary-key", true);
}

describe("the unit of work's unions", () => {
    test("the errors carry the operation and reason they were made with", () => {
        const unavailable = new UnitOfWorkUnavailableError("scope-ended", "chunk()");
        const untracked = new UntrackedRowError("not-tracked", "notes", null);
        const race = new UpsertRaceError("updateOrCreate()", "notes");

        expect([unavailable.reason, unavailable.operation]).toEqual(["scope-ended", "chunk()"]);
        expect(untracked.reason).toBe("not-tracked");
        expect(race.operation).toBe("updateOrCreate()");
        expect(unionsHoldTheirMembers).toBeInstanceOf(Function);
        expect(operationsOutsideTheirUnionsDoNotCompile).toBeInstanceOf(Function);
    });
});
