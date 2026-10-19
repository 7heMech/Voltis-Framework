import { describe, expect, test } from "bun:test";

import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { now } from "@voltis/modules/Database/Query/Helpers/now";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import type { NoTimestampsTable } from "@voltis/modules/Database/Schema/Types/NoTimestampsTable";
import type { NoVersionColumnTable } from "@voltis/modules/Database/Schema/Types/NoVersionColumnTable";

/**
 * How `table()` types its `timestamps` and `versionColumn` options, and
 * the marks it gives a table declared without them: `true` compiles
 * only when the table declares the columns it means, a name only when
 * it is a declared column, and the object form of `timestamps` takes
 * exactly `createdAt` and `updatedAt`. A table left without an option
 * carries its mark — `NoTimestampsTable`, `NoVersionColumnTable` —
 * which `alias()` keeps and the calls that need the option read, so
 * `withTimestamps()` on a table with nothing to stamp is a compile
 * error. The runtime twins of each refusal are pinned in
 * `TableDefinition.test.ts` and the builder and repository suites.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;
type Carries<TableType, Mark> = TableType extends Mark ? true : false;

const plainPosts = table("plain_posts", { id: idPrimaryKey(), title: text(), version: integer().default(1), ...timestamps() });
const stampedPosts = table("stamped_posts", { id: idPrimaryKey(), title: text(), ...timestamps() }, { timestamps: true });
const events = table("events", {
    id: idPrimaryKey(),
    publishedAt: timestamptz(3).default(now()),
    editedAt: timestamptz(3).default(now()),
}, { timestamps: { createdAt: "publishedAt", updatedAt: "editedAt" } });
const versionedPosts = table("versioned_posts", { id: idPrimaryKey(), version: integer().default(1) }, { versionColumn: true });
const ledgers = table("ledgers", { id: idPrimaryKey(), revision: integer().default(1) }, { versionColumn: "revision" });
const plainAlias = alias(plainPosts, "p");
const stampedAlias = alias(stampedPosts, "s");
const versionedAlias = alias(versionedPosts, "v");

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

function marks(): void
{
    type _Marks = [
        Expect<Equal<Carries<typeof plainPosts, NoTimestampsTable>, true>>,
        Expect<Equal<Carries<typeof plainPosts, NoVersionColumnTable>, true>>,
        Expect<Equal<Carries<typeof stampedPosts, NoTimestampsTable>, false>>,
        Expect<Equal<Carries<typeof stampedPosts, NoVersionColumnTable>, true>>,
        Expect<Equal<Carries<typeof events, NoTimestampsTable>, false>>,
        Expect<Equal<Carries<typeof versionedPosts, NoVersionColumnTable>, false>>,
        Expect<Equal<Carries<typeof versionedPosts, NoTimestampsTable>, true>>,
        Expect<Equal<Carries<typeof ledgers, NoVersionColumnTable>, false>>,
        Expect<Equal<Carries<typeof plainAlias, NoTimestampsTable>, true>>,
        Expect<Equal<Carries<typeof plainAlias, NoVersionColumnTable>, true>>,
        Expect<Equal<Carries<typeof stampedAlias, NoTimestampsTable>, false>>,
        Expect<Equal<Carries<typeof versionedAlias, NoVersionColumnTable>, false>>,
    ];

    const marksHold: _Marks = [true, true, true, true, true, true, true, true, true, true, true, true];

    void marksHold;
}

function builderGates(): void
{
    void builders.update(stampedPosts).set({ title: "t" }).withTimestamps();
    void builders.update(stampedAlias).set({ title: "t" }).withTimestamps();
    void builders.update(events).set({ editedAt: now() }).withTimestamps();

    // The opt-outs compile on every table, since they change nothing where nothing is managed.
    void builders.update(plainPosts).set({ title: "t" }).withoutTimestamps().withoutVersioning();
    void builders.insert(plainPosts).values({ title: "t" }).withoutTimestamps().withoutVersioning();
    void builders.merge(plainPosts).using(stampedPosts, plainPosts.id.eq(stampedPosts.id as never)).withoutTimestamps().withoutVersioning();

    // @ts-expect-error — withTimestamps() on a table declared without the timestamps option
    void builders.update(plainPosts).set({ title: "t" }).withTimestamps();
    // @ts-expect-error — and on its alias, which keeps the mark
    void builders.update(plainAlias).set({ title: "t" }).withTimestamps();
    // @ts-expect-error — and on a table that versions its rows but stamps nothing
    void builders.update(versionedPosts).increment(versionedPosts.version).withTimestamps();
}

function refusedDeclarations(): void
{
    // @ts-expect-error — true means createdAt and updatedAt, which this table does not declare
    table("bare", { id: idPrimaryKey(), title: text() }, { timestamps: true });
    // @ts-expect-error — nor createdAt alone
    table("bare", { id: idPrimaryKey(), createdAt: timestamptz(3).default(now()) }, { timestamps: true });
    // @ts-expect-error — the object form names declared columns only
    table("bare", { id: idPrimaryKey(), ...timestamps() }, { timestamps: { createdAt: "createdAt", updatedAt: "editedAt" } });
    // @ts-expect-error — and names both
    table("bare", { id: idPrimaryKey(), ...timestamps() }, { timestamps: { createdAt: "createdAt" } });
    // @ts-expect-error — and nothing beside them: a deletedAt here would never be stamped
    table("bare", { id: idPrimaryKey(), ...timestamps(), ...softDeletes() }, { timestamps: { createdAt: "createdAt", updatedAt: "updatedAt", deletedAt: "deletedAt" } });
    // @ts-expect-error — the timestamps setting takes true or an object, never false
    table("bare", { id: idPrimaryKey(), ...timestamps() }, { timestamps: false });
    // @ts-expect-error — true means a column named version, which this table does not declare
    table("bare", { id: idPrimaryKey(), revision: integer().default(1) }, { versionColumn: true });
    // @ts-expect-error — a name must be a declared column
    table("bare", { id: idPrimaryKey(), version: integer().default(1) }, { versionColumn: "revision" });
    // @ts-expect-error — the versionColumn setting takes true or a name, never false
    table("bare", { id: idPrimaryKey(), version: integer().default(1) }, { versionColumn: false });
}

describe("the managed-column options' typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([typeof marks, typeof builderGates, typeof refusedDeclarations]).toEqual(["function", "function", "function"]);
    });
});
