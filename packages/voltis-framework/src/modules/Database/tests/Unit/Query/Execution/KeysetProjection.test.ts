import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { InvalidCursorError } from "#voltis/modules/Database/Errors/InvalidCursorError";
import { KeysetJoinShape } from "#voltis/modules/Database/Query/Execution/Internal/KeysetJoinShape";
import { KeysetProjection } from "#voltis/modules/Database/Query/Execution/Internal/KeysetProjection";
import { PostgresDialect } from "#voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { QueryGrammarResolver } from "#voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { SortDirection } from "#voltis/modules/Database/Query/Ast/SortDirection";
import { TemporalKind } from "#voltis/modules/Database/Schema/Types/TemporalKind";
import { archive, teams, users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { coalesce } from "#voltis/modules/Database/Query/Helpers/coalesce";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import type { CompiledQuery } from "#voltis/modules/Database/Query/Execution/Types/CompiledQuery";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { KeysetContext } from "#voltis/modules/Database/Query/Execution/Types/KeysetContext";
import type { OrderItemNode } from "#voltis/modules/Database/Query/Ast/ProjectionNode";
import type { SelectStatementNode } from "#voltis/modules/Database/Query/Ast/StatementNode";
import type { SourceLike } from "#voltis/modules/Database/Query/Builders/Types/SourceLike";

/**
 * What the two keyset walks share, one static at a time. The hidden
 * keyset entries carry a temporal key as the server's own text:
 * `created_at::text` reaches the driver under the text OID, so the
 * microseconds the datetime primitives cannot hold never get truncated
 * on the way back into the next boundary. Every other key is projected
 * as it is. The nullability judgement and the cell-kind checks are the
 * other two guards a walk leans on before it binds anything.
 */

const events = table("events", {
    id: serial().primaryKey(),
    createdAt: timestamptz("created_at"),
    rank: integer(),
    deletedAt: timestamptz("deleted_at").nullable(),
});

const dependencies = buildQueryBuilderDependencies();
const builders = new QueryBuilderFactory(dependencies);
const grammar = QueryGrammarResolver.resolve(new PostgresDialect());

/** A walk's context over the given sources, with the select list the builder recorded — `null` for "nothing selected". */
function contextOf(node: SelectStatementNode, sources: readonly SourceLike[], selectedItems: KeysetContext["selectedItems"] = null): KeysetContext
{
    return { dependencies, node, sources, selectedItems };
}

function noJoins(node: SelectStatementNode, sources: readonly SourceLike[]): KeysetJoinShape
{
    return KeysetJoinShape.resolve("paginate()", node, sources);
}

/** The archive email selected beside the hidden keyset entries for `keys`, compiled so the entries carry their driver aliases. */
function compiledWithKeys(keys: readonly OrderItemNode[]): CompiledQuery
{
    const node = builders.from(archive).select(archive.email).node as SelectStatementNode;
    const visible = KeysetProjection.visibleItems(contextOf(node, [archive], [{ key: "email", expression: archive.email, hidden: false }]), "paginate()");

    return grammar.compile({ ...node, projection: [...visible, ...KeysetProjection.hiddenItems(keys)] });
}

function captureQueryBuildError(work: () => unknown): QueryBuildError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(QueryBuildError);

        return thrown as QueryBuildError;
    }

    throw new Error("expected the call to throw QueryBuildError, but it returned");
}

function captureInvalidCursor(work: () => unknown): InvalidCursorError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(InvalidCursorError);

        return thrown as InvalidCursorError;
    }

    throw new Error("expected the call to throw InvalidCursorError, but it returned");
}

describe("KeysetProjection", () => {
    describe("hiddenItems() carries a temporal key as text", () => {
        test("a timestamptz key is projected under a text cast with the text family; a numeric key stays bare and opaque", () => {
            const [temporalEntry, numericEntry] = KeysetProjection.hiddenItems([events.createdAt.desc().node, events.rank.asc().node]);

            expect(temporalEntry.hidden).toBe(true);
            expect(temporalEntry.outputKey).toBe("voltis_keyset_0");
            expect(temporalEntry.family).toBe(ColumnFamily.Text);
            expect(temporalEntry.expression.kind).toBe("cast");
            expect(temporalEntry.expression.kind === "cast" && temporalEntry.expression.targetType.typeName).toBe("text");
            expect(temporalEntry.expression.kind === "cast" && temporalEntry.expression.expression).toEqual(events.createdAt.node);

            expect(numericEntry.outputKey).toBe("voltis_keyset_1");
            expect(numericEntry.family).toBe(ColumnFamily.Opaque);
            expect(numericEntry.expression).toEqual(events.rank.node);
        });

        test("a temporal expression DERIVED from a column keeps the kind, so its boundary is cast too — the `coalesce()` the never-null guard recommends", () => {
            const [entry] = KeysetProjection.hiddenItems([coalesce(events.deletedAt, events.createdAt).desc().node]);

            expect(entry.expression.kind).toBe("cast");
            expect(entry.family).toBe(ColumnFamily.Text);
        });
    });

    describe("tieBreakerItem() is the primary key as an order item", () => {
        test("it is marked never-null whatever the column says, and carries no temporal kind for an integer key", () => {
            const item = KeysetProjection.tieBreakerItem(events.id, SortDirection.Descending);

            expect(item.direction).toBe(SortDirection.Descending);
            expect(item.isNeverNull).toBe(true);
            expect(item.temporalKind).toBeNull();
            expect(item.expression).toEqual(events.id.node);
        });

        test("a temporal column used as a tie-breaker keeps its kind — the boundary still travels as text", () => {
            const item = KeysetProjection.tieBreakerItem(events.createdAt, SortDirection.Ascending);

            expect(item.isNeverNull).toBe(true);
            expect(item.temporalKind).toBe(TemporalKind.Instant);
        });
    });

    describe("visibleItems() is the flat row a walk hands back", () => {
        test("with nothing selected over one source, the source's own columns in declaration order", () => {
            const node = builders.from(archive).node as SelectStatementNode;
            const items = KeysetProjection.visibleItems(contextOf(node, [archive]), "paginate()");

            expect(items.map((item) => item.outputKey)).toEqual(["id", "email", "plan", "createdAt", "teamId"]);
            expect(items.every((item) => item.hidden === false && item.kind === "projection_item")).toBe(true);
        });

        test("with a selection recorded, exactly those items under their keys — a joined query included", () => {
            const joined = builders.from(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)).select(archive.email, teams.name.as("team"));
            const selected = [
                { key: "email", expression: archive.email, hidden: false },
                { key: "team", expression: teams.name, hidden: false },
            ];
            const items = KeysetProjection.visibleItems(contextOf(joined.node as SelectStatementNode, [archive, teams], selected), "chunk()");

            expect(items.map((item) => item.outputKey)).toEqual(["email", "team"]);
            expect(items[1].expression).toEqual(teams.name.node);
        });

        test("a JOINED query with nothing selected has a nested shape and no row to walk — refused under the walk's verb", () => {
            const joined = builders.from(archive).innerJoin(teams, archive.teamId.eq(teams.id as never)).node as SelectStatementNode;
            const error = captureQueryBuildError(() => KeysetProjection.visibleItems(contextOf(joined, [archive, teams]), "chunk()"));

            expect(error.message).toContain("chunk() over a joined query with nothing selected has a nested shape and no row to walk — select the columns it should expose");
        });
    });

    describe("hiddenItems() facts the assembler and the walk rely on", () => {
        test("every entry is hidden, decode-free and keyed by position, whatever the key's kind", () => {
            const entries = KeysetProjection.hiddenItems([events.id.asc().node, events.createdAt.asc().node, coalesce(events.rank, 0).asc().node]);

            expect(entries.map((entry) => entry.outputKey)).toEqual(["voltis_keyset_0", "voltis_keyset_1", "voltis_keyset_2"]);
            expect(entries.every((entry) => entry.hidden && entry.decode === DeclaredDecode.None)).toBe(true);
            expect(entries.map((entry) => entry.family)).toEqual([ColumnFamily.Opaque, ColumnFamily.Text, ColumnFamily.Opaque]);
        });

        test("no keys, no entries", () => {
            expect(KeysetProjection.hiddenItems([])).toEqual([]);
        });
    });

    describe("keyCellsOf() reads the boundary out of a driver row", () => {
        test("the cells come back in key order, read by the hidden entries' aliases and never by the visible ones", () => {
            const compiled = compiledWithKeys([archive.createdAt.desc().node, archive.id.desc().node]);
            const [emailAlias, createdAtAlias, idAlias] = compiled.projection.entries.map((entry) => entry.alias);

            expect(KeysetProjection.keyCellsOf({ [emailAlias]: "a@example.com", [createdAtAlias]: "2026-01-01 12:00:00.123456+00", [idAlias]: 7 }, compiled))
                .toEqual(["2026-01-01 12:00:00.123456+00", 7]);
        });

        test("a NULL cell is handed back as null — the never-null guard, not this reader, decides whether that can happen", () => {
            const compiled = compiledWithKeys([archive.id.asc().node]);
            const [emailAlias, idAlias] = compiled.projection.entries.map((entry) => entry.alias);

            expect(KeysetProjection.keyCellsOf({ [emailAlias]: "a", [idAlias]: null }, compiled)).toEqual([null]);
        });

        test("a row missing a keyset cell is refused naming the alias — the projection and the statement disagree", () => {
            const compiled = compiledWithKeys([archive.id.asc().node]);
            const [emailAlias, idAlias] = compiled.projection.entries.map((entry) => entry.alias);
            const error = captureQueryBuildError(() => KeysetProjection.keyCellsOf({ [emailAlias]: "a" }, compiled));

            expect(error.message).toContain(`the driver row carries no keyset cell '${idAlias}' — the projection and the statement disagree`);
        });

        test("a keyset cell inherited through the row's prototype is missing, not present", () => {
            const compiled = compiledWithKeys([archive.id.asc().node]);
            const [emailAlias, idAlias] = compiled.projection.entries.map((entry) => entry.alias);
            const row = Object.create({ [idAlias]: 7 }) as Record<string, DatabaseValue>;

            row[emailAlias] = "a";

            expect(captureQueryBuildError(() => KeysetProjection.keyCellsOf(row, compiled)).message).toContain("carries no keyset cell");
        });
    });

    describe("isNeverNull() judges a key against the JOIN shape, not the declaration alone", () => {
        const plain = builders.from(users).node as SelectStatementNode;

        test.each([
            ["an expression that declares itself never-null", coalesce(users.name, "").node, true, true],
            ["a declared NOT NULL column of the base table", users.email.node, false, true],
            ["a primary key", users.id.node, false, true],
            ["a nullable column", users.name.node, false, false],
            ["a non-column expression that promises nothing", users.name.isNull().node, false, false],
            ["a column of a source the query does not carry", teams.name.node, false, false],
            ["a column node naming a property the table never declared", { ...users.email.node, property: "ghost" }, false, false],
        ])("%s", (_label, expression, isNeverNullExpression, expected) => {
            expect(KeysetProjection.isNeverNull(expression, isNeverNullExpression, [users], noJoins(plain, [users]))).toBe(expected);
        });

        test("Regression: a NOT NULL column of a LEFT-JOINED source is nullable in the result — the join shape wins over the declaration", () => {
            const leftJoined = builders.from(archive).leftJoin(teams, archive.teamId.eq(teams.id as never)).node as SelectStatementNode;
            const shape = KeysetJoinShape.resolve("paginate()", leftJoined, [archive, teams]);

            expect(shape.isNullable("teams")).toBe(true);
            expect(KeysetProjection.isNeverNull(teams.name.node, false, [archive, teams], shape)).toBe(false);
            expect(KeysetProjection.isNeverNull(teams.id.node, false, [archive, teams], shape)).toBe(false);
            expect(KeysetProjection.isNeverNull(archive.id.node, false, [archive, teams], shape)).toBe(true);
        });

        test("a named query's columns are treated as nullable — coalesce() is the way to promise otherwise", () => {
            const recent = builders.from(archive).select(archive.id).as("recent");
            const over = builders.from(recent).node as SelectStatementNode;
            const [idColumn] = recent.$columns;

            expect(KeysetProjection.isNeverNull(idColumn.node, false, [recent], noJoins(over, [recent]))).toBe(false);
            expect(KeysetProjection.isNeverNull(coalesce(idColumn, 0).node, true, [recent], noJoins(over, [recent]))).toBe(true);
        });
    });

    describe("requireCellKinds() checks a decoded boundary before anything is bound", () => {
        test.each([
            ["a temporal key", users.createdAt.asc().node, "2026-01-01 12:00:00.123456+00"],
            ["a boolean key", users.active.asc().node, true],
            ["a numeric key holding a number", users.id.asc().node, 7],
            ["a numeric key holding a bigint", users.bigCount.asc().node, 7n],
            ["a numeric key holding the int8 text the driver hands back", users.bigCount.asc().node, "9007199254740993"],
            ["a text key", users.email.asc().node, "a@example.com"],
            ["an enum key", users.plan.asc().node, "pro"],
            ["a derived key, checked no further", coalesce(users.name, "").asc().node, 42],
        ])("%s accepts its own kind", (_label, key, cell) => {
            expect(() => KeysetProjection.requireCellKinds([key], [cell], [users])).not.toThrow();
        });

        test.each([
            ["a NULL cell under any key — every key is never-null by construction", users.id.asc().node, null],
            ["a temporal key handed a number", users.createdAt.asc().node, 1_700_000_000_000],
            ["a boolean key handed the text 'true'", users.active.asc().node, "true"],
            ["a numeric key handed a boolean", users.id.asc().node, true],
            ["a text key handed a number", users.email.asc().node, 1],
            ["an enum key handed a number", users.plan.asc().node, 1],
            ["a text key handed text holding a lone surrogate", users.email.asc().node, "a\uD800b"],
            ["a temporal key handed text holding a lone surrogate", users.createdAt.asc().node, "2026-01-01\uDC00"],
            ["a numeric key handed int8 text holding a lone surrogate", users.bigCount.asc().node, "7\uD800"],
            ["a derived key handed text holding a lone surrogate", coalesce(users.name, "").asc().node, "\uD800"],
            // No stored text holds a NUL either: the server refuses one in any text it is sent.
            ["a text key handed text holding a NUL", users.email.asc().node, "a\u0000b"],
            ["a temporal key handed text holding a NUL", users.createdAt.asc().node, "2026-01-01\u0000"],
            ["a derived key handed a lone NUL", coalesce(users.name, "").asc().node, "\u0000"],
        ])("%s is refused as one detail-free InvalidCursorError", (_label, key, cell) => {
            const error = captureInvalidCursor(() => KeysetProjection.requireCellKinds([key], [cell], [users]));

            expect(error.cause).toBeUndefined();
            expect(error.code).toBe("database-cursor-invalid");
        });

        test("every key is checked, not just the first — a bad cell in the tie-breaker position is refused", () => {
            expect(() => KeysetProjection.requireCellKinds([users.email.asc().node, users.id.asc().node], ["a", "7"], [users])).not.toThrow();
            captureInvalidCursor(() => KeysetProjection.requireCellKinds([users.email.asc().node, users.id.asc().node], ["a", true], [users]));
        });

        test("a key over a named query's column has no declaration to type it by, so only NULL is refused", () => {
            const recent = builders.from(archive).select(archive.id).as("recent");
            const [idColumn] = recent.$columns;

            expect(() => KeysetProjection.requireCellKinds([idColumn.asc().node], [true], [recent])).not.toThrow();
            captureInvalidCursor(() => KeysetProjection.requireCellKinds([idColumn.asc().node], [null], [recent]));
        });
    });
});
