import { describe, expect, test } from "bun:test";

import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";

const dialect = new PostgresDialect();

describe("PostgresDialect", () => {
    describe("parameterPlaceholder", () => {
        test("emits $n for the 1-based position — the first bind is $1, never $0", () => {
            expect(dialect.parameterPlaceholder(1)).toBe("$1");
            expect(dialect.parameterPlaceholder(2)).toBe("$2");
            expect(dialect.parameterPlaceholder(42)).toBe("$42");
        });
    });

    describe("escapeIdentifier", () => {
        test("a plain identifier is double-quoted", () => {
            expect(dialect.escapeIdentifier("users")).toBe('"users"');
        });

        test("dots qualify — each segment is quoted separately", () => {
            expect(dialect.escapeIdentifier("user.email")).toBe('"user"."email"');
            expect(dialect.escapeIdentifier("app.users.email")).toBe('"app"."users"."email"');
        });

        test("an embedded double quote is doubled — the one escape the quoting needs", () => {
            expect(dialect.escapeIdentifier('we"ird')).toBe('"we""ird"');
        });

        test("consecutive embedded quotes each double", () => {
            expect(dialect.escapeIdentifier('a""b')).toBe('"a""""b"');
        });

        test("quoting delegates character validity to the server — unicode and $-suffixed names pass through quoted", () => {
            expect(dialect.escapeIdentifier("café")).toBe('"café"');
            expect(dialect.escapeIdentifier("🙂col")).toBe('"🙂col"');
            expect(dialect.escapeIdentifier("col$1")).toBe('"col$1"');
        });

        test("a space-only segment is legal — Postgres accepts any quoted non-empty name", () => {
            expect(dialect.escapeIdentifier(" ")).toBe('" "');
        });

        test("an empty segment between dots fails naming the identifier and the qualification rule", () => {
            expect(() => dialect.escapeIdentifier("a..b")).toThrow(SqlCompilationError);
            expect(() => dialect.escapeIdentifier("a..b")).toThrow(
                "Identifier 'a..b' contains an empty segment — dots qualify"
            );
        });

        test("leading, trailing and lone dots are empty segments too", () => {
            expect(() => dialect.escapeIdentifier(".a")).toThrow(SqlCompilationError);
            expect(() => dialect.escapeIdentifier("a.")).toThrow(SqlCompilationError);
            expect(() => dialect.escapeIdentifier(".")).toThrow(SqlCompilationError);
        });

        test("the empty string is one empty segment", () => {
            expect(() => dialect.escapeIdentifier("")).toThrow(SqlCompilationError);
        });
    });
});
