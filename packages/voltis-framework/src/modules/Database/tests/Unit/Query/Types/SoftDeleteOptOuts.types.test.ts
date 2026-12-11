import { describe, expect, test } from "bun:test";

import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { alias } from "#voltis/modules/Database/Schema/Helpers/alias";
import { archive, authors, books } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { Equal, Expect } from "#voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * How the soft-delete opt-outs are typed: `withTrashed()` and
 * `onlyTrashed()` hand back the builder they were called on, unchanged
 * in its state, on a select, an update, a delete and a merge, where
 * `onlyTrashed()` is refused and typed `never`; they take a table, or
 * an `alias()` of one, and nothing else; and the statements with no
 * source of their own to filter — an insert, a write's returning form,
 * a truncate, a merge before its source — have no opt-out at all.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

function optOutsHandBackTheBuilder(): void
{
    const select = builders.from(authors).where(authors.id.eq(1));
    const update = builders.update(books).set({ title: "x" }).where(books.id.eq(1));
    const deletion = builders.delete(books).where(books.id.eq(1));
    const merge = builders.merge(archive).using(authors, archive.id.eq(authors.id)).whenMatched().thenDelete();

    type _Pins = [
        Expect<Equal<ReturnType<typeof select.withTrashed>, typeof select>>,
        Expect<Equal<ReturnType<typeof select.onlyTrashed>, typeof select>>,
        Expect<Equal<ReturnType<typeof update.withTrashed>, typeof update>>,
        Expect<Equal<ReturnType<typeof update.onlyTrashed>, typeof update>>,
        Expect<Equal<ReturnType<typeof deletion.withTrashed>, typeof deletion>>,
        Expect<Equal<ReturnType<typeof deletion.onlyTrashed>, typeof deletion>>,
        Expect<Equal<ReturnType<typeof merge.withTrashed>, typeof merge>>,
        Expect<Equal<ReturnType<typeof merge.onlyTrashed>, never>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

function optOutsTakeTablesAndTheirAliases(): void
{
    const coauthors = alias(authors, "coauthors");
    const listed = builders.from(authors).select(authors.id).as("listed");

    void builders.from(authors).innerJoin(coauthors, coauthors.id.eq(authors.id)).withTrashed(authors, coauthors).toSql();
    void builders.from(authors).onlyTrashed(coauthors);

    // @ts-expect-error — a named query is no table: its own builder decided its filter
    void builders.from(listed).withTrashed(listed);
    // @ts-expect-error — a column is no table
    void builders.from(authors).withTrashed(authors.id);
    // @ts-expect-error — nor is a table's name
    void builders.from(authors).onlyTrashed("authors");
}

function statementsWithNoOptOut(): void
{
    // @ts-expect-error — an insert reads no source of its own; the select it inserts from is a builder with its own filter
    void builders.insert(archive).withTrashed();
    // @ts-expect-error — a write's returning form is its statement, already built
    void builders.delete(books).where(books.id.eq(1)).returning().withTrashed();
    // @ts-expect-error — a truncate reads nothing
    void builders.truncate(books).withTrashed();
    // @ts-expect-error — a merge has no source to opt out for until using() names one
    void builders.merge(archive).withTrashed();
}

describe("the soft-delete opt-outs' typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([
            typeof optOutsHandBackTheBuilder,
            typeof optOutsTakeTablesAndTheirAliases,
            typeof statementsWithNoOptOut,
        ]).toEqual(["function", "function", "function"]);
    });
});
