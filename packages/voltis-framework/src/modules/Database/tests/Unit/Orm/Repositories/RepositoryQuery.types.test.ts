import { describe, expect, test } from "bun:test";

import { idPrimaryKey, table, TableRepository, text } from "@voltis/modules/Database/main";
import type { MutableRow } from "@voltis/modules/Database/main";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { LinkedOffsetPage, LinkedPage, OffsetPage, Page } from "@voltis/modules/Pagination/main";
import type { Equal, Expect } from "@voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * A repository query's narrowed surface: it filters, orders, limits and
 * locks, and its finishing calls hand back the repository's rows. Joins,
 * partial selects, set operations and streams are absent, since they
 * change what a row is or hand rows out untracked, and they stay on the
 * query builder. The member list is pinned whole, so a verb added to
 * the query is a deliberate decision that updates this file.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

const notes = table("notes", { id: idPrimaryKey(), body: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

type NoteQuery = ReturnType<NoteRepository["query"]>;
type NoteRow = MutableRow<typeof notes>;

type RepositoryQueryMembers =
    | "with"
    | "whereHas"
    | "whereDoesntHave"
    | "where"
    | "pipe"
    | "when"
    | "unless"
    | "whenPresent"
    | "whenAbsent"
    | "orderBy"
    | "reorder"
    | "latest"
    | "oldest"
    | "limit"
    | "offset"
    | "lockForUpdate"
    | "lockForNoKeyUpdate"
    | "lockForShare"
    | "lockForKeyShare"
    | "withTrashed"
    | "onlyTrashed"
    | "get"
    | "first"
    | "firstOrFail"
    | "count"
    | "exists"
    | "paginate"
    | "paginateByOffset"
    | "chunk";

function theSurfaceIsExactlyTheNarrowedVerbs(): void
{
    type _Pins = [
        Expect<Equal<keyof NoteQuery, RepositoryQueryMembers>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

function theVerbsThatChangeWhatARowIsAreAbsent(query: NoteQuery): void
{
    // @ts-expect-error — a join changes what a row is, so it stays on the query builder
    void query.join;

    // @ts-expect-error — a partial select hands back something other than the table's row
    void query.select;

    // @ts-expect-error — a set operation combines rows of other queries
    void query.union;

    // @ts-expect-error — a stream hands rows out one at a time, untracked
    void query.stream;

    // @ts-expect-error — a grouping hands back groups, not rows
    void query.groupBy;
}

async function theFinishingCallsHandBackTheRepositorysRows(query: NoteQuery, request: HttpRequest): Promise<void>
{
    const rows = await query.get();
    const first = await query.first();
    const firstOrFailed = await query.firstOrFail();
    const counted = await query.count();
    const existing = await query.exists();
    const keysetPage = await query.paginate({ size: 10 });
    const linkedKeysetPage = await query.paginate(request);
    const offsetPage = await query.paginateByOffset({ page: 1, size: 10 });
    const linkedOffsetPage = await query.paginateByOffset(request);
    const batches = query.chunk(10);
    const walked = query.chunk(10, () => undefined);

    type _Pins = [
        Expect<Equal<typeof rows, readonly NoteRow[]>>,
        Expect<Equal<typeof first, NoteRow | null>>,
        Expect<Equal<typeof firstOrFailed, NoteRow>>,
        Expect<Equal<typeof counted, number>>,
        Expect<Equal<typeof existing, boolean>>,
        Expect<Equal<typeof keysetPage, Page<NoteRow>>>,
        Expect<Equal<typeof linkedKeysetPage, LinkedPage<NoteRow>>>,
        Expect<Equal<typeof offsetPage, OffsetPage<NoteRow>>>,
        Expect<Equal<typeof linkedOffsetPage, LinkedOffsetPage<NoteRow>>>,
        Expect<Equal<typeof batches, AsyncGenerator<readonly NoteRow[], void, undefined>>>,
        Expect<Equal<typeof walked, Promise<void>>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

function everyFilterKeepsTheQuerysType(query: NoteQuery): void
{
    const filtered = query
        .where(notes.body.eq("draft"))
        .pipe((scoped) => scoped.limit(5))
        .when(true, (scoped) => scoped.offset(1))
        .unless(false, (scoped) => scoped.orderBy(notes.id.asc()))
        .whenPresent("draft" as string | null, (scoped, body) => scoped.where(notes.body.eq(body)))
        .whenAbsent(null, (scoped) => scoped)
        .reorder(notes.id.desc())
        .latest(notes.id)
        .oldest(notes.id)
        .lockForUpdate()
        .lockForNoKeyUpdate({ noWait: true })
        .lockForShare({ skipLocked: true })
        .lockForKeyShare()
        .withTrashed();

    type _Pins = [
        Expect<Equal<typeof filtered, NoteQuery>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

function aConditionIsABoolean(query: NoteQuery, teamId: number): void
{
    // @ts-expect-error — when() tests a condition, never a value's truthiness: 0 would skip
    void query.when(teamId, (scoped) => scoped);

    // @ts-expect-error — and unless() too
    void query.unless("draft", (scoped) => scoped);
}

describe("a repository query's types", () => {
    test("the file loads", () => {
        expect(theSurfaceIsExactlyTheNarrowedVerbs).toBeInstanceOf(Function);
        expect(theVerbsThatChangeWhatARowIsAreAbsent).toBeInstanceOf(Function);
        expect(theFinishingCallsHandBackTheRepositorysRows).toBeInstanceOf(Function);
        expect(everyFilterKeepsTheQuerysType).toBeInstanceOf(Function);
        expect(aConditionIsABoolean).toBeInstanceOf(Function);
    });
});
