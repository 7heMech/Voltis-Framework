import { describe, expect, test } from "bun:test";

import { WriteOrderCycleError } from "@voltis/modules/Database/Errors/WriteOrderCycleError";
import { WriteOrder } from "@voltis/modules/Database/Orm/UnitOfWork/WriteOrder";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { foreignKey } from "@voltis/modules/Database/Schema/Helpers/foreignKey";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { ConstraintDeferrability } from "@voltis/modules/Database/Types/ConstraintDeferrability";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { PlannedWrite } from "@voltis/modules/Database/Orm/Types/PlannedWrite";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * The order a commit's writes go out in. INSERTs come first, a
 * referenced table's before the tables that reference it; then UPDATEs,
 * in the same table order; then DELETEs, the referencing tables' first.
 * Tables no foreign key relates go by name, so two commits writing the
 * same tables reach them in the same order, and within a table the
 * writes keep the order they were planned in. A foreign key checked at
 * COMMIT orders nothing; a cycle of the others is refused where order
 * is needed — among tables that all gain rows, or all lose them — and
 * ordered by name among tables that are only updated.
 *
 * The order reads only each write's operation and table, so the writes
 * here carry nothing else.
 */

const authors = table("authors", { id: idPrimaryKey(), name: text() });
const books = table("books", { id: idPrimaryKey(), authorId: foreignId((): ReferencedColumn => authors.id), title: text() });
const chapters = table("chapters", { id: idPrimaryKey(), bookId: foreignId((): ReferencedColumn => books.id), heading: text() });
const categories = table("categories", {
    id: idPrimaryKey(),
    parentId: foreignId((): ReferencedColumn => categories.id).nullable(),
    name: text(),
});

// A cycle, and a table that only references into it.
const hens = table("hens", { id: idPrimaryKey(), firstEggId: foreignId((): ReferencedColumn => eggs.id).nullable() });
const eggs = table("eggs", { id: idPrimaryKey(), henId: foreignId((): ReferencedColumn => hens.id) });
const nests = table("nests", { id: idPrimaryKey(), henId: foreignId((): ReferencedColumn => hens.id) });

// The same cycle with one key checked at COMMIT.
const drafts = table("drafts", {
    id: idPrimaryKey(),
    reviewId: foreignId((): ReferencedColumn => reviews.id, { deferrable: ConstraintDeferrability.InitiallyDeferred }).nullable(),
});
const reviews = table("reviews", { id: idPrimaryKey(), draftId: foreignId((): ReferencedColumn => drafts.id) });

// Names that sort differently by code unit than by eye.
const orders = table("orders", { id: idPrimaryKey(), reference: text() });
const orderItems = table("order_items", { id: idPrimaryKey(), sku: text() });
const upperCased = table("Zeta", { id: idPrimaryKey(), label: text() });
const lowerCased = table("alpha", { id: idPrimaryKey(), label: text() });
const audits = table("audits", { id: idPrimaryKey(), note: text() });
const billingAccounts = table("accounts", { id: idPrimaryKey(), owner: text() }, { schema: "billing" });

// A composite key, ordered by the one table its columns belong to.
const memberships = table(
    "memberships",
    { teamId: integer(), userId: integer(), role: text() },
    { primaryKey: ["teamId", "userId"] }
);
const assignments = table(
    "assignments",
    { id: idPrimaryKey(), teamId: integer(), userId: integer(), task: text() },
    { foreignKeys: (columns) => [foreignKey(columns.teamId, columns.userId).references(() => [memberships.teamId, memberships.userId])] }
);

// A key whose target no declared table built: a named query's column.
const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());
const recentAuthors = builders.from(authors).select(authors.id).as("recent_authors");
const mentions = table("mentions", { id: idPrimaryKey(), authorId: foreignId((): ReferencedColumn => recentAuthors.id as never) });

type WriteOperation = PlannedWrite["operation"];
type DeclaredTable = { readonly $definition: unknown };

/** A planned write carrying only what the order reads, labelled so a case can read its order back. */
function writeOf(operation: WriteOperation, writtenTable: DeclaredTable, label: string = ""): PlannedWrite
{
    return { operation: operation, binding: { table: writtenTable.$definition }, stagedObject: { label: label } } as unknown as PlannedWrite;
}

/** Each write of an order as `operation table`, with its label when it has one. */
function describeOrder(orderedWrites: readonly PlannedWrite[]): readonly string[]
{
    return orderedWrites.map((write) =>
    {
        const label = (write.stagedObject as { readonly label: string }).label;
        const tableName = write.binding.table.schema === null ? write.binding.table.name : `${write.binding.table.schema}.${write.binding.table.name}`;

        return label === "" ? `${write.operation} ${tableName}` : `${write.operation} ${tableName} ${label}`;
    });
}

function orderOf(writes: readonly PlannedWrite[]): readonly string[]
{
    return describeOrder(new WriteOrder().order(writes));
}

describe("WriteOrder", () => {
    describe("phases", () => {
        test("INSERTs come first, then UPDATEs, then DELETEs, whatever order the writes were planned in", () => {
            expect(orderOf([
                writeOf("delete", audits),
                writeOf("update", audits),
                writeOf("insert", audits),
            ])).toEqual(["insert audits", "update audits", "delete audits"]);
        });

        test("a removal's part rows go in the DELETE phase, ordered with the DELETEs", () => {
            expect(orderOf([
                writeOf("delete", books),
                writeOf("delete-parts", chapters),
                writeOf("insert", authors),
            ])).toEqual(["insert authors", "delete-parts chapters", "delete books"]);
        });
    });

    describe("tables a foreign key relates", () => {
        test("an INSERT into a referenced table goes before the INSERTs into the tables that reference it, along the whole chain", () => {
            expect(orderOf([
                writeOf("insert", chapters),
                writeOf("insert", books),
                writeOf("insert", authors),
            ])).toEqual(["insert authors", "insert books", "insert chapters"]);
        });

        test("UPDATEs keep the same table order", () => {
            expect(orderOf([writeOf("update", chapters), writeOf("update", authors), writeOf("update", books)])).toEqual([
                "update authors",
                "update books",
                "update chapters",
            ]);
        });

        test("DELETEs go the other way, the referencing tables' rows first", () => {
            expect(orderOf([writeOf("delete", authors), writeOf("delete", books), writeOf("delete", chapters)])).toEqual([
                "delete chapters",
                "delete books",
                "delete authors",
            ]);
        });

        test("a composite key orders by the one table its columns reference", () => {
            expect(orderOf([writeOf("insert", assignments), writeOf("insert", memberships)])).toEqual([
                "insert memberships",
                "insert assignments",
            ]);
        });

        test("a key whose target no declared table built orders nothing, and the tables go by name", () => {
            expect(orderOf([writeOf("insert", mentions), writeOf("insert", authors)])).toEqual(["insert authors", "insert mentions"]);
            expect(orderOf([writeOf("delete", authors), writeOf("delete", mentions)])).toEqual(["delete mentions", "delete authors"]);
        });
    });

    describe("tables no foreign key relates", () => {
        test("go by name, compared code unit by code unit: 'order_items' before 'orders', and a capital before any lower-case letter", () => {
            expect(orderOf([
                writeOf("insert", orders),
                writeOf("insert", lowerCased),
                writeOf("insert", orderItems),
                writeOf("insert", upperCased),
            ])).toEqual(["insert Zeta", "insert alpha", "insert order_items", "insert orders"]);
        });

        test("a table declaring a schema goes by its schema-qualified name", () => {
            // By bare name, accounts would come before audits.
            expect(orderOf([writeOf("insert", billingAccounts), writeOf("insert", audits)])).toEqual([
                "insert audits",
                "insert billing.accounts",
            ]);
        });

        test("the DELETE phase reverses the name order", () => {
            expect(orderOf([writeOf("delete", orders), writeOf("delete", orderItems), writeOf("delete", lowerCased)])).toEqual([
                "delete orders",
                "delete order_items",
                "delete alpha",
            ]);
        });
    });

    describe("within one table", () => {
        test("writes keep the order they were planned in, in every phase", () => {
            expect(orderOf([
                writeOf("insert", audits, "second"),
                writeOf("delete", audits, "fourth"),
                writeOf("insert", audits, "first"),
                writeOf("delete", audits, "third"),
            ])).toEqual(["insert audits second", "insert audits first", "delete audits fourth", "delete audits third"]);
        });

        test("a table that references itself orders nothing, so a child planned before its parent stays first", () => {
            expect(orderOf([writeOf("insert", categories, "child"), writeOf("insert", categories, "parent")])).toEqual([
                "insert categories child",
                "insert categories parent",
            ]);
        });
    });

    describe("cycles", () => {
        test("a cycle among inserted tables is refused, naming the cycle's tables and not a table that only references into it", () => {
            const refusal = FailureCapture.thrown(
                () => new WriteOrder().order([writeOf("insert", nests), writeOf("insert", hens), writeOf("insert", eggs)]),
                WriteOrderCycleError
            );

            expect(refusal.tableNames).toEqual(["eggs", "hens"]);
            expect(refusal.message).toContain("commit() cannot order the writes for tables 'eggs', 'hens': their foreign keys form a cycle");
            expect(refusal.message).toContain("Declare one of those foreign keys deferrable initially deferred, or split the writes over two commit() calls inside one transactional().");
        });

        test("a cycle among deleted tables is refused too", () => {
            const refusal = FailureCapture.thrown(
                () => new WriteOrder().order([writeOf("delete", hens), writeOf("delete", eggs)]),
                WriteOrderCycleError
            );

            expect(refusal.tableNames).toEqual(["eggs", "hens"]);
        });

        test("a cycle among tables that are only updated goes by name, since an UPDATE changes no key", () => {
            expect(orderOf([writeOf("update", hens), writeOf("update", eggs), writeOf("update", nests)])).toEqual([
                "update eggs",
                "update hens",
                "update nests",
            ]);
        });

        test("the INSERT phase needs order only among the tables it writes, so inserting into one table of a cycle is ordered", () => {
            expect(orderOf([writeOf("insert", nests), writeOf("insert", hens), writeOf("update", eggs)])).toEqual([
                "insert hens",
                "insert nests",
                "update eggs",
            ]);
        });

        test("a key checked at COMMIT orders nothing, so it breaks the cycle: the table the other key references goes first", () => {
            expect(orderOf([writeOf("insert", reviews), writeOf("insert", drafts)])).toEqual(["insert drafts", "insert reviews"]);
            expect(orderOf([writeOf("delete", drafts), writeOf("delete", reviews)])).toEqual(["delete reviews", "delete drafts"]);
        });
    });
});
