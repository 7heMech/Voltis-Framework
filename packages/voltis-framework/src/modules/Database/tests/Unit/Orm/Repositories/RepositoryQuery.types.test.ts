import { describe, expect, test } from "bun:test";

import { AggregateRepository, belongsTo, foreignId, idPrimaryKey, relations, table, TableRepository, text } from "@voltis/modules/Database/main";
import type { InferInsert, InferRow, MutableRow, ReferencedColumn, RepositoryQuery } from "@voltis/modules/Database/main";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Identity } from "@voltis/modules/Domain/Identity";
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
 * A reusable scope typed with the query's two-argument form, which
 * leaves open whether the query loads relations, fits `pipe()` and the
 * conditional verbs of a query over its table and objects, of either
 * tier, and the query they hand back keeps the flag of the query they
 * were called on: a table repository's query still loads relations and
 * filters by them after one, and an aggregate repository's query still
 * cannot. A scope generic over its rows fits a query whose rows carry
 * loaded relations as well: a `with()` view's query, or a query after
 * `with()`.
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

// A table read by both tiers: a table repository declaring a relation,
// and an aggregate repository, which loads none.
const writers = table("writers", { id: idPrimaryKey(), name: text() });
const drafts = table("drafts", { id: idPrimaryKey(), title: text(), writerId: foreignId((): ReferencedColumn => writers.id) });

class DraftRepository extends TableRepository<typeof drafts>
{
    protected readonly table = drafts;

    public readonly relations = relations(drafts, {
        writer: belongsTo(writers, drafts.writerId),
    });
}

class Draft extends AggregateRoot<number>
{
    public static reconstitute(id: number): Draft
    {
        return new Draft(Identity.of(id));
    }
}

class DraftAggregateRepository extends AggregateRepository<typeof drafts, Draft>
{
    protected readonly table = drafts;

    protected toDomain(row: InferRow<typeof drafts>): Draft
    {
        return Draft.reconstitute(row.id);
    }

    protected toRow(_draft: Draft): InferInsert<typeof drafts>
    {
        return { title: "Draft", writerId: 1 };
    }
}

type DraftRow = MutableRow<typeof drafts>;
type DraftQuery = ReturnType<DraftRepository["query"]>;
type DraftAggregateQuery = ReturnType<DraftAggregateRepository["query"]>;

/** The row a query's first() hands back, when there is one. */
type FirstRowOf<Query extends { first(): Promise<unknown> }> = NonNullable<Awaited<ReturnType<Query["first"]>>>;

// Reusable scopes as a module writes them, typed with the query's
// two-argument form: for each tier's objects, with and without a value.
function titledRows(query: RepositoryQuery<typeof drafts, DraftRow>): RepositoryQuery<typeof drafts, DraftRow>
{
    return query.where(drafts.title.eq("Draft"));
}

function titledRowsAs(query: RepositoryQuery<typeof drafts, DraftRow>, title: string): RepositoryQuery<typeof drafts, DraftRow>
{
    return query.where(drafts.title.eq(title));
}

function titledDrafts(query: RepositoryQuery<typeof drafts, Draft>): RepositoryQuery<typeof drafts, Draft>
{
    return query.where(drafts.title.eq("Draft"));
}

function titledDraftsAs(query: RepositoryQuery<typeof drafts, Draft>, title: string): RepositoryQuery<typeof drafts, Draft>
{
    return query.where(drafts.title.eq(title));
}

// A scope generic over its rows, which fits a query whose rows carry
// loaded relations too: a with() view's query, or a query after with().
function titledRowsOfAnyLoad<Row extends DraftRow>(query: RepositoryQuery<typeof drafts, Row>, title: string): RepositoryQuery<typeof drafts, Row>
{
    return query.where(drafts.title.eq(title));
}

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

function aScopeTypedWithTheTwoArgumentFormFitsEitherTiersQuery(
    draftRows: DraftRepository,
    draftAggregates: DraftAggregateRepository,
    title: string | null
): void
{
    const piped = draftRows.query().pipe(titledRows);
    const pipedAggregates = draftAggregates.query().pipe(titledDrafts);
    const conditional = draftRows.query()
        .when(true, titledRows)
        .unless(false, titledRows)
        .whenPresent(title, titledRowsAs)
        .whenAbsent(title, titledRows);
    const conditionalAggregates = draftAggregates.query()
        .when(true, titledDrafts)
        .unless(false, titledDrafts)
        .whenPresent(title, titledDraftsAs)
        .whenAbsent(title, titledDrafts);

    type _Pins = [
        // Regression: these verbs took only a callback typed with the
        // query's own relation-loading flag, so a scope typed with the
        // two-argument form failed to compile on a table repository's
        // query, whose flag is true.
        Expect<Equal<typeof piped, DraftQuery>>,
        Expect<Equal<typeof conditional, DraftQuery>>,
        // An aggregate repository's query keeps its own flag too.
        Expect<Equal<typeof pipedAggregates, DraftAggregateQuery>>,
        Expect<Equal<typeof conditionalAggregates, DraftAggregateQuery>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

async function aScopedQueryKeepsTheRelationLoadingOfTheQueryItCameFrom(
    draftRows: DraftRepository,
    draftAggregates: DraftAggregateRepository
): Promise<void>
{
    const loaded = await draftRows.query().pipe(titledRows).with(draftRows.relations.writer).get();
    const filtered = draftRows.query().pipe(titledRows).whereHas(draftRows.relations.writer);
    const conditionallyLoaded = await draftRows.query().when(true, titledRows).with(draftRows.relations.writer).first();

    type _Pins = [
        // A table repository's query still loads relations after a
        // scope, and filters by them.
        Expect<Equal<(typeof loaded)[number]["writer"]["name"], string>>,
        Expect<Equal<typeof filtered, DraftQuery>>,
        Expect<Equal<NonNullable<typeof conditionallyLoaded>["writer"]["name"], string>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;

    // @ts-expect-error — a scope lends an aggregate repository's query no relations to load
    void draftAggregates.query().pipe(titledDrafts).with(draftRows.relations.writer);

    // @ts-expect-error — nor any to filter by
    void draftAggregates.query().when(true, titledDrafts).whereHas(draftRows.relations.writer);

    // @ts-expect-error — nor after unless()
    void draftAggregates.query().unless(false, titledDrafts).whereHas(draftRows.relations.writer);

    // @ts-expect-error — nor after whenPresent()
    void draftAggregates.query().whenPresent("Draft" as string | null, titledDraftsAs).whereHas(draftRows.relations.writer);

    // @ts-expect-error — nor after whenAbsent()
    void draftAggregates.query().whenAbsent(null, titledDrafts).whereHas(draftRows.relations.writer);
}

function aScopeGenericOverItsRowsFitsAQueryThatLoadsRelations(draftRows: DraftRepository, title: string | null): void
{
    // On a with() view's query, after query().with(), and by reference;
    // each query still filters by a relation after the scope.
    const onView = draftRows.with(draftRows.relations.writer).query()
        .pipe((query) => titledRowsOfAnyLoad(query, "Draft"))
        .whereHas(draftRows.relations.writer);
    const afterWith = draftRows.query()
        .with(draftRows.relations.writer)
        .pipe((query) => titledRowsOfAnyLoad(query, "Draft"))
        .whereHas(draftRows.relations.writer);
    const onViewByReference = draftRows.with(draftRows.relations.writer).query()
        .whenPresent(title, titledRowsOfAnyLoad)
        .whereHas(draftRows.relations.writer);
    const onPlainRows = draftRows.query().pipe((query) => titledRowsOfAnyLoad(query, "Draft"));

    type _Pins = [
        // The rows keep the relation the query loads.
        Expect<Equal<FirstRowOf<typeof onView>["writer"]["name"], string>>,
        Expect<Equal<FirstRowOf<typeof afterWith>["writer"]["name"], string>>,
        Expect<Equal<FirstRowOf<typeof onViewByReference>["writer"]["name"], string>>,
        // And a query of plain rows stays one.
        Expect<Equal<typeof onPlainRows, DraftQuery>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

function aCallbackIsStillTypedAsTheQueryItIsGiven(draftRows: DraftRepository, draftAggregates: DraftAggregateRepository): void
{
    // An inline callback is typed as the query it is called with, so on a
    // table repository's query it can filter by a relation, and a scope
    // typed with that query's own type fits as it did.
    const inline = draftRows.query().pipe((query) => query.whereHas(draftRows.relations.writer));
    const inlineConditional = draftRows.query().when(true, (query) => query.whereDoesntHave(draftRows.relations.writer));
    const inlineUnless = draftRows.query().unless(false, (query) => query.whereHas(draftRows.relations.writer));
    const inlineWithValue = draftRows.query().whenPresent(
        "Draft" as string | null,
        (query, title) => query.whereHas(draftRows.relations.writer).where(drafts.title.eq(title))
    );
    const inlineWhenAbsent = draftRows.query().whenAbsent(null, (query) => query.whereDoesntHave(draftRows.relations.writer));
    const ownTyped = draftRows.query().pipe((query: DraftQuery): DraftQuery => query.limit(5));

    type _Pins = [
        Expect<Equal<typeof inline, DraftQuery>>,
        Expect<Equal<typeof inlineConditional, DraftQuery>>,
        Expect<Equal<typeof inlineUnless, DraftQuery>>,
        Expect<Equal<typeof inlineWithValue, DraftQuery>>,
        Expect<Equal<typeof inlineWhenAbsent, DraftQuery>>,
        Expect<Equal<typeof ownTyped, DraftQuery>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;

    // On an aggregate repository's query the callback is given that
    // query, which filters by no relation, through every verb.

    // @ts-expect-error — the query pipe() gives its callback filters by no relation
    void draftAggregates.query().pipe((query) => query.whereHas(draftRows.relations.writer));

    // @ts-expect-error — nor the one when() gives
    void draftAggregates.query().when(true, (query) => query.whereHas(draftRows.relations.writer));

    // @ts-expect-error — nor the one unless() gives
    void draftAggregates.query().unless(false, (query) => query.whereHas(draftRows.relations.writer));

    // @ts-expect-error — nor the one whenPresent() gives
    void draftAggregates.query().whenPresent("Draft" as string | null, (query) => query.whereHas(draftRows.relations.writer));

    // @ts-expect-error — nor the one whenAbsent() gives
    void draftAggregates.query().whenAbsent(null, (query) => query.whereHas(draftRows.relations.writer));
}

function aScopeForAnotherQueryIsRefused(draftRows: DraftRepository, draftAggregates: DraftAggregateRepository): void
{
    // @ts-expect-error — a scope typed for a query that loads relations needs one, which an aggregate repository's query is not
    void draftAggregates.query().pipe((query: RepositoryQuery<typeof drafts, Draft, true>): RepositoryQuery<typeof drafts, Draft, true> => query);

    // @ts-expect-error — and when() refuses it the same way
    void draftAggregates.query().when(true, (query: RepositoryQuery<typeof drafts, Draft, true>): RepositoryQuery<typeof drafts, Draft, true> => query);

    // @ts-expect-error — a scope typed for an aggregate repository's objects does not fit a table repository's rows
    void draftRows.query().pipe(titledDrafts);

    // @ts-expect-error — a scope over another table
    void draftRows.query().pipe((query: NoteQuery): NoteQuery => query);

    // @ts-expect-error — a callback hands back a query of the same table, never another table's
    void draftRows.query().pipe((): RepositoryQuery<typeof notes, NoteRow> => new NoteRepository().query());

    // @ts-expect-error — a callback hands back a query, never the rows it would read
    void draftRows.query().pipe((query) => query.get());

    // @ts-expect-error — whenPresent() hands its callback the value, so a scope taking a value of another type is refused
    void draftRows.query().whenPresent(1 as number | null, titledRowsAs);
}

describe("a repository query's types", () => {
    test("the file loads", () => {
        expect(theSurfaceIsExactlyTheNarrowedVerbs).toBeInstanceOf(Function);
        expect(theVerbsThatChangeWhatARowIsAreAbsent).toBeInstanceOf(Function);
        expect(theFinishingCallsHandBackTheRepositorysRows).toBeInstanceOf(Function);
        expect(everyFilterKeepsTheQuerysType).toBeInstanceOf(Function);
        expect(aConditionIsABoolean).toBeInstanceOf(Function);
        expect(aScopeTypedWithTheTwoArgumentFormFitsEitherTiersQuery).toBeInstanceOf(Function);
        expect(aScopedQueryKeepsTheRelationLoadingOfTheQueryItCameFrom).toBeInstanceOf(Function);
        expect(aCallbackIsStillTypedAsTheQueryItIsGiven).toBeInstanceOf(Function);
        expect(aScopeGenericOverItsRowsFitsAQueryThatLoadsRelations).toBeInstanceOf(Function);
        expect(aScopeForAnotherQueryIsRefused).toBeInstanceOf(Function);
    });
});
