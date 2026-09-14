import { describe, expect, test } from "bun:test";

import { FragmentSplicer } from "@voltis/modules/Database/Sql/FragmentSplicer";
import { IdentifierFragment } from "@voltis/modules/Database/Sql/IdentifierFragment";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { SPLICE_INTO } from "@voltis/modules/Database/Sql/SpliceProtocol";
import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlInterpolation } from "@voltis/modules/Database/Types/SqlInterpolation";

/**
 * The ONE walk from a fragment tree to SQL text — shared by the tagged
 * compiler and the query grammar, which is what makes a `sql` fragment
 * inside a builder and a builder inside a template renumber their
 * binds identically. The rule the whole numbering rests on: a
 * parameter is pushed BEFORE its placeholder is written, so the
 * placeholder's number is the parameter count after the push.
 */

const splicer = new FragmentSplicer(new PostgresDialect());

function captureSqlCompilationError(work: () => unknown): SqlCompilationError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(SqlCompilationError);

        return thrown as SqlCompilationError;
    }

    throw new Error("expected the splice to throw SqlCompilationError, but it returned");
}

function emptySink(): SpliceSink
{
    return { textPieces: [], parameters: [], declaredLock: null, encryptedParameters: [] };
}

function splicedOf(fragment: SqlFragment): { readonly text: string; readonly parameters: readonly unknown[] }
{
    const sink = emptySink();

    splicer.splice(fragment, sink);

    return { text: sink.textPieces.join(""), parameters: sink.parameters };
}

describe("FragmentSplicer", () => {
    describe("the four deliberate non-bind paths", () => {
        test("an IdentifierFragment writes its ESCAPED name and binds nothing", () => {
            expect(splicedOf(new SqlFragment(["select ", ""], [new IdentifierFragment("we\"ird")])))
                .toEqual({ text: "select \"we\"\"ird\"", parameters: [] });
        });

        test("a nested fragment is walked inline, its own interpolations continuing the numbering", () => {
            expect(splicedOf(new SqlFragment(["a ", " b"], [new SqlFragment(["inner ", ""], [1])])))
                .toEqual({ text: "a inner $1 b", parameters: [1] });
        });

        test("a value carrying the splice protocol writes ITSELF into the shared sink", () => {
            expect(splicedOf(new SqlFragment(["where ", ""], [users.email.eq("v") as never])))
                .toEqual({ text: "where (\"users\".\"email\" = $1)", parameters: ["v"] });
        });

        test("everything else binds", () => {
            expect(splicedOf(new SqlFragment(["select ", ""], ["x"]))).toEqual({ text: "select $1", parameters: ["x"] });
        });
    });

    describe("the numbering discipline", () => {
        test("Regression: a parameter is pushed BEFORE its placeholder is written", () => {
            // A spliceable interpolation reads the sink mid-walk: if the
            // placeholder were written first, the number it saw would be
            // one behind, and every nested fragment would renumber
            // wrongly.
            let parameterCountAtWrite = -1;
            const recorder: SqlInterpolation = {
                [SPLICE_INTO]: (sink: SpliceSink): void => {
                    parameterCountAtWrite = sink.parameters.length;
                    sink.textPieces.push("<here>");
                },
            } as never;

            const spliced = splicedOf(new SqlFragment(["a ", " ", ""], ["first" as never, recorder]));

            expect(parameterCountAtWrite).toBe(1);
            expect(spliced.text).toBe("a $1 <here>");
        });

        test("several interpolations number in text order", () => {
            expect(splicedOf(new SqlFragment(["", ", ", ""], ["a", "b"])))
                .toEqual({ text: "$1, $2", parameters: ["a", "b"] });
        });

        test("a fragment spliced into a sink that already holds binds CONTINUES its numbering", () => {
            const sink = emptySink();

            sink.parameters.push("already");
            splicer.splice(new SqlFragment(["select ", ""], ["x"]), sink);

            expect(sink.textPieces.join("")).toBe("select $2");
        });

        test("the same fragment spliced twice binds twice — a fragment is a template, not a shared bind", () => {
            const sink = emptySink();
            const fragment = new SqlFragment(["a ", ""], ["x"]);

            splicer.splice(fragment, sink);
            splicer.splice(fragment, sink);

            expect(sink.textPieces.join("")).toBe("a $1a $2");
            expect(sink.parameters).toEqual(["x", "x"]);
        });
    });

    describe("interpolations that are not values", () => {
        test("undefined fails loud rather than reaching the wire as an accidental NULL", () => {
            expect(captureSqlCompilationError(() => splicedOf(new SqlFragment(["select ", ""], [undefined as never]))).message)
                .toBe("A template interpolation is undefined — use null for SQL NULL.");
        });

        test("a SPARSE hole is the same undefined, and is refused the same way", () => {
            const sparse = new Array<SqlInterpolation>(1);

            expect(captureSqlCompilationError(() => splicedOf(new SqlFragment(["a", "b"], sparse))).message)
                .toContain("A template interpolation is undefined");
        });

        test.each([
            ["a promise", Promise.resolve(1), "a Promise", "await it before binding"],
            ["a class instance", new Map(), "an instance of a class", "an ordering, a builder or another class instance"],
        ])("%s is refused by the value domain, naming what it is and the remedy", (_label, value, whatPhrase, remedyPhrase) => {
            const error = captureSqlCompilationError(() => splicedOf(new SqlFragment(["select ", ""], [value as never])));

            expect(error.message).toContain(`A template interpolation is ${whatPhrase}, not a database value`);
            expect(error.message).toContain(remedyPhrase);
        });

        test("null IS a value and binds as SQL NULL", () => {
            expect(splicedOf(new SqlFragment(["select ", ""], [null]))).toEqual({ text: "select $1", parameters: [null] });
        });
    });

    describe("the sink's other fields are the grammar's, not the splicer's", () => {
        test("splicing a plain fragment touches neither the declared lock nor the encrypted marks", () => {
            const sink = emptySink();

            splicer.splice(new SqlFragment(["select ", ""], ["x"]), sink);

            expect(sink.declaredLock).toBeNull();
            expect(sink.encryptedParameters).toEqual([]);
        });
    });
});
