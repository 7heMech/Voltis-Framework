import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { PostgresDialect } from "#voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { SPLICE_INTO } from "#voltis/modules/Database/Sql/SpliceProtocol";
import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { enumType } from "#voltis/modules/Database/Schema/Helpers/enumType";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { valuesSource } from "#voltis/modules/Database/Schema/Helpers/valuesSource";
import type { GeneratedExpression } from "#voltis/modules/Database/Schema/Types/GeneratedExpression";
import type { SpliceSink } from "#voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlSpliceable } from "#voltis/modules/Database/Sql/SpliceProtocol";

/**
 * A `VALUES` list standing as a row source. Its column builders exist
 * to give every cell a CAST — that is what lets Postgres type a values
 * list under binds, and what makes an enum column compare as the enum
 * rather than as text. Every row supplies every column, because a
 * values list has no defaults to fall back on — and no table computes
 * a cell, so a generated column has no place in one.
 */

const dialect = new PostgresDialect();

/**
 * A generation expression, stored uncalled by `generatedAs()` — the
 * body never runs at declaration.
 */
function lowerUserEmail(): GeneratedExpression<string>
{
    return users.email.lower();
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

function spliceOf(spliceable: SqlSpliceable): { readonly text: string; readonly parameters: readonly unknown[] }
{
    const sink: SpliceSink = { textPieces: [], parameters: [], declaredLock: null, encryptedParameters: [] };

    spliceable[SPLICE_INTO](sink, dialect);

    return { text: sink.textPieces.join(""), parameters: sink.parameters };
}

describe("ValuesSource", () => {
    describe("declaration refusals", () => {
        test.each([
            ["an empty alias", ""],
            ["an alias holding NUL", "a\x00b"],
        ])("%s is refused", (_label, alias) => {
            const error = captureQueryBuildError(() => valuesSource(alias, { sku: text() }, [{ sku: "a-1" }]));

            expect(error.message).toContain("a values source alias must be a non-empty name without NUL characters");
        });

        test("Regression: a '__proto__' alias, and a '__proto__' column, are refused at the call — both are row keys", () => {
            expect(captureQueryBuildError(() => valuesSource("__proto__", { sku: text() }, [{ sku: "a-1" }])).message)
                .toContain("a values source alias cannot be '__proto__' — as a row key it would set the prototype, not a property");
            expect(captureQueryBuildError(() => valuesSource("incoming", { ["__proto__"]: text() } as never, [{}] as never)).message)
                .toContain("a values source column cannot be '__proto__' — as a row key it would set the prototype, not a property");
        });

        test("a source declaring no column is refused, naming the alias", () => {
            const error = captureQueryBuildError(() => valuesSource("incoming", {}, [{}]));

            expect(error.message).toContain("a values source needs at least one column — 'incoming' declares none");
        });

        test("a source with no rows is refused by the ROW guard, not the column one", () => {
            const error = captureQueryBuildError(() => valuesSource("incoming", { sku: text() }, []));

            expect(error.message).toContain("a values source needs at least one row — 'incoming' has none");
        });

        test.each([
            ["a '$'-prefixed column", "$sku"],
            ["an empty column name", ""],
            ["a column name holding NUL", "s\x00ku"],
        ])("%s is refused, echoing the offending name", (_label, propertyName) => {
            const error = captureQueryBuildError(() =>
                valuesSource("incoming", { [propertyName]: text() }, [{ [propertyName]: "a-1" }] as never)
            );

            expect(error.message).toContain("a values source column needs a non-empty name without a '$' prefix or NUL characters");
            expect(error.message).toContain(propertyName);
        });

        test("an encrypted column is refused — a values list binds as written and never crosses the cipher boundary", () => {
            const error = captureQueryBuildError(() =>
                valuesSource("incoming", { secret: text().encrypted() }, [{ secret: "1234" }])
            );

            expect(error.message).toContain("a values source cannot declare an encrypted column — 'secret' of 'incoming' would bind its rows in the clear");
            expect(error.message).toContain("insert it with values() instead");
        });
    });

    describe("the rows", () => {
        test("a row missing a key is refused, naming the 1-based row and the column", () => {
            const error = captureQueryBuildError(() =>
                valuesSource("incoming", { sku: text(), quantity: integer() }, [{ sku: "a-1" }] as never)
            );

            expect(error.message).toContain("row 1 of values source 'incoming' has no value for 'quantity'");
            expect(error.message).toContain("every row supplies every column; bind null for NULL");
        });

        test("the row number counts from one across the whole list, not from the first bad row", () => {
            const error = captureQueryBuildError(() =>
                valuesSource("incoming", { sku: text() }, [{ sku: "a-1" }, {}] as never)
            );

            expect(error.message).toContain("row 2 of values source 'incoming' has no value for 'sku'");
        });

        test("a null cell is accepted and binds SQL NULL — the refusal message's own instruction", () => {
            const source = valuesSource("incoming", { sku: text() }, [{ sku: null as never }]);

            expect(source.$toSourceNode().rows).toEqual([[{ kind: "bind", value: null, castTo: null }]]);
        });

        test("a plain value binds, and the CAST lives on the column declaration rather than the cell", () => {
            const source = valuesSource("incoming", { quantity: integer() }, [{ quantity: 2 }]);
            const node = source.$toSourceNode();

            expect(node.rows).toEqual([[{ kind: "bind", value: 2, castTo: null }]]);
            expect(node.columns[0].type).toMatchObject({ typeName: "int4" });
        });

        test("an enum column declares its own type as the column's cast, so its cells compare as the enum", () => {
            const source = valuesSource("incoming", { plan: enumType("app.plan", ["free", "pro"]) }, [{ plan: "free" }]);

            expect(source.$toSourceNode().columns[0].type).toMatchObject({ typeName: "plan", schemaName: "app" });
        });

        test("an EXPRESSION cell contributes its node instead of binding", () => {
            const source = valuesSource("incoming", { quantity: integer() }, [{ quantity: users.loginCount as never }]);

            expect(source.$toSourceNode().rows[0][0]).toEqual(users.loginCount.node);
        });

        test("an undefined cell is refused by the missing-value guard — absence is never a default here", () => {
            const error = captureQueryBuildError(() =>
                valuesSource("incoming", { sku: text() }, [{ sku: undefined as never }])
            );

            expect(error.message).toContain("has no value for 'sku'");
        });
    });

    describe("the source's own surface", () => {
        test("$columns is one column object per key, qualified by the source's alias", () => {
            const source = valuesSource("incoming", { sku: text(), quantity: integer() }, [{ sku: "a-1", quantity: 2 }]);

            expect(source.$columns.map((column) => [column.$table, column.$column])).toEqual([
                ["incoming", "sku"],
                ["incoming", "quantity"],
            ]);
        });

        test("a values list leaves nothing for an outer query to resolve", () => {
            expect(valuesSource("incoming", { sku: text() }, [{ sku: "a-1" }]).$freeAliases).toEqual([]);
        });

        test("$toSourceNode() carries the alias, the column names, families and decodes", () => {
            const source = valuesSource("incoming", { sku: text(), total: bigint().asNumber() }, [{ sku: "a-1", total: 5 }]);
            const node = source.$toSourceNode();

            expect(node.kind).toBe("values");
            expect(node.alias).toBe("incoming");
            expect(node.columns.map((column) => [column.name, column.family, column.decode])).toEqual([
                ["sku", ColumnFamily.Text, DeclaredDecode.None],
                ["total", ColumnFamily.Numeric, DeclaredDecode.Number],
            ]);
        });

        test("the column name is the property name — a values list has no naming rule to apply", () => {
            const source = valuesSource("incoming", { unitPrice: integer() }, [{ unitPrice: 1 }]);

            expect(source.$toSourceNode().columns[0].name).toBe("unitPrice");
        });
    });

    describe("the splice protocol", () => {
        test("writes the values list with each cell's bind, in row then column order", () => {
            const source = valuesSource("incoming", { sku: text(), quantity: integer() }, [
                { sku: "a-1", quantity: 2 },
                { sku: "b-2", quantity: 3 },
            ]);

            expect(spliceOf(source).parameters).toEqual(["a-1", 2, "b-2", 3]);
        });

        test("the emitted text names the alias and its columns", () => {
            const source = valuesSource("incoming", { sku: text() }, [{ sku: "a-1" }]);
            const { text: spliced } = spliceOf(source);

            expect(spliced).toContain("\"incoming\"");
            expect(spliced).toContain("\"sku\"");
        });
    });

    describe("a generated column has no place in a values list", () => {
        test("an identity column is refused — a values list has no table to compute it", () => {
            const error = captureQueryBuildError(() => valuesSource("incoming", { id: integer().identity() }, [{ id: 1 }]));

            expect(error.message).toContain(
                "a values source cannot declare a generated column — 'id' of 'incoming' would be computed by a table, and a values " +
                "list has no table; declare it as a plain column"
            );
        });

        test("a column carrying a generation expression is refused by the same guard, naming that column", () => {
            const error = captureQueryBuildError(() =>
                valuesSource("incoming", { slug: text().generatedAs(lowerUserEmail) }, [{ slug: "a-1" }])
            );

            expect(error.message).toContain("a values source cannot declare a generated column — 'slug' of 'incoming' would be computed by a table");
        });

        test("a by-default identity is accepted — it is an identity, not a generated column, so a supplied value is honest", () => {
            const source = valuesSource("incoming", { id: integer().identity({ generation: "by default" }) }, [{ id: 1 }]);

            expect(source.$columns.map((column) => column.$column)).toEqual(["id"]);
            expect(source.$toSourceNode().rows).toEqual([[{ kind: "bind", value: 1, castTo: null }]]);
        });

        test("columns are judged in key order — the first generated column is the one named", () => {
            const error = captureQueryBuildError(() =>
                valuesSource("incoming", { first: integer().identity(), second: integer().identity() }, [{ first: 1, second: 2 }])
            );

            expect(error.message).toContain("'first' of 'incoming'");
            expect(error.message).not.toContain("'second'");
        });

        /*
         * The two refusals never compete on one column: an encrypted
         * column refuses a generation expression at declaration, in
         * either call order, so which guard runs first within a column
         * is unobservable here. What is observable is that whole
         * columns are judged in key order — the first offending column
         * is named, whichever of the two refusals it trips.
         */
        test("an encrypted column and a generated column are judged in key order — whichever comes first is the refusal named", () => {
            const encryptedKeyFirst = captureQueryBuildError(() =>
                valuesSource("incoming", { a: text().encrypted(), b: integer().identity() }, [{ a: "x", b: 1 }])
            );

            expect(encryptedKeyFirst.message).toContain("a values source cannot declare an encrypted column — 'a' of 'incoming'");
            expect(encryptedKeyFirst.message).not.toContain("generated column");

            const generatedKeyFirst = captureQueryBuildError(() =>
                valuesSource("incoming", { b: integer().identity(), a: text().encrypted() }, [{ b: 1, a: "x" }])
            );

            expect(generatedKeyFirst.message).toContain("a values source cannot declare a generated column — 'b' of 'incoming'");
            expect(generatedKeyFirst.message).not.toContain("encrypted column");
        });
    });
});
