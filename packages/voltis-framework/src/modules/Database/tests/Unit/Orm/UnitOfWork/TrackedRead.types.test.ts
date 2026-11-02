import { describe, expect, test } from "bun:test";

import type { RelationLoadContext } from "@voltis/modules/Database/Orm/Types/RelationLoadContext";
import type { RepositoryReader } from "@voltis/modules/Database/Orm/Types/RepositoryReader";
import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";
import type { TrackedRead } from "@voltis/modules/Database/Orm/UnitOfWork/TrackedRead";
import type { UnitOfWorkEngine } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { Equal, Expect } from "@voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * Nothing tracks rows without a tracked read: hydrating rows, loading
 * relations onto held objects and a relation load each take one, and
 * require it, so a read path that never began one does not compile. A
 * read parameter made optional, or widened to an operation's name,
 * would reopen that, and fails here.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

function trackingTakesATrackedRead(): void
{
    type _Pins = [
        Expect<Equal<Parameters<UnitOfWorkEngine["beginRead"]>, [operation: RepositoryReadOperation]>>,
        Expect<Equal<ReturnType<UnitOfWorkEngine["beginRead"]>, TrackedRead>>,
        Expect<Equal<ReturnType<TrackedRead["liveState"]>, UnitOfWorkState | null>>,
        Expect<Equal<Parameters<RepositoryReader<object>["hydrate"]>, [rows: readonly DatabaseRow[], read: TrackedRead]>>,
        Expect<Equal<Parameters<RepositoryReader<object>["complete"]>, [objects: readonly object[], read: TrackedRead]>>,
        Expect<Equal<RelationLoadContext["read"], TrackedRead>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

function aReadCannotBeLeftOut(reader: RepositoryReader<object>, rows: readonly DatabaseRow[]): void
{
    // @ts-expect-error — hydrating rows needs the read the call began
    void reader.hydrate(rows);

    // @ts-expect-error — an operation's name is no read
    void reader.hydrate(rows, "get()");

    // @ts-expect-error — loading relations onto held objects needs the read too
    void reader.complete([]);
}

describe("the tracked read's types", () => {
    test("the file loads", () => {
        expect(trackingTakesATrackedRead).toBeInstanceOf(Function);
        expect(aReadCannotBeLeftOut).toBeInstanceOf(Function);
    });
});
