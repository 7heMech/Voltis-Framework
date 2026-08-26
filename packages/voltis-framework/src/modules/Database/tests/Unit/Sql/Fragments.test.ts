import { describe, expect, test } from "bun:test";

import { IdentifierFragment } from "@voltis/modules/Database/Sql/IdentifierFragment";
import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import type { SqlInterpolation } from "@voltis/modules/Database/Types/SqlInterpolation";

describe("SqlFragment", () => {
    describe("the template arity invariant — one more string part than interpolations", () => {
        test("a valid pairing constructs and exposes its parts as given", () => {
            const strings = ["select ", " from t"];
            const values: SqlInterpolation[] = [1];
            const fragment = new SqlFragment(strings, values);

            expect(fragment.strings).toBe(strings);
            expect(fragment.values).toBe(values);
        });

        test("a zero-interpolation fragment needs exactly one string part", () => {
            expect(new SqlFragment(["select 1"], []).values).toEqual([]);
        });

        test("equal counts fail loud with both counts in the message", () => {
            expect(() => new SqlFragment(["a"], [1])).toThrow(SqlCompilationError);
            expect(() => new SqlFragment(["a"], [1])).toThrow(
                "received 1 string part(s) for 1 interpolation(s)"
            );
        });

        test("too many string parts fail loud too — the invariant cuts both ways", () => {
            expect(() => new SqlFragment(["a", "b", "c"], [1])).toThrow(SqlCompilationError);
        });

        test("the degenerate empty pairing fails — zero string parts can never carry a template", () => {
            expect(() => new SqlFragment([], [])).toThrow(SqlCompilationError);
        });
    });
});

describe("IdentifierFragment", () => {
    describe("construction accepts what some engine can represent", () => {
        test("a plain name is stored verbatim", () => {
            expect(new IdentifierFragment("email").name).toBe("email");
        });

        test("a dotted name is accepted at construction — per-segment validation belongs to the dialect", () => {
            expect(new IdentifierFragment("user.email").name).toBe("user.email");
        });

        test("a name containing a double quote is accepted — escaping is the dialect's job, not construction's", () => {
            expect(new IdentifierFragment('we"ird').name).toBe('we"ird');
        });

        test("a space-only name is accepted — a quoted space is a legal identifier", () => {
            expect(new IdentifierFragment(" ").name).toBe(" ");
        });
    });

    describe("construction rejects what NO engine can represent", () => {
        test("an empty name fails loud", () => {
            expect(() => new IdentifierFragment("")).toThrow(SqlCompilationError);
            expect(() => new IdentifierFragment("")).toThrow("An identifier cannot be empty.");
        });

        test("a NUL anywhere in the name fails loud", () => {
            // "a\x00b" carries U+0000 between the letters — written as
            // an escape so the file stays plain text.
            const nameWithNul = "a\x00b";

            expect(nameWithNul.charCodeAt(1)).toBe(0);
            expect(() => new IdentifierFragment(nameWithNul)).toThrow(SqlCompilationError);
            expect(() => new IdentifierFragment(nameWithNul)).toThrow(
                "An identifier cannot contain a NUL character."
            );
        });
    });

    describe("both fragment errors sit in the compilation family", () => {
        test("arity and identifier failures are SqlCompilationError with no parameter attribution", () => {
            const arityFailure = (): SqlFragment => new SqlFragment(["a"], [1]);
            const identifierFailure = (): IdentifierFragment => new IdentifierFragment("");

            for (const failing of [arityFailure, identifierFailure])
            {
                try
                {
                    failing();
                    throw new Error("expected the construction to throw");
                }
                catch (thrown)
                {
                    expect(thrown).toBeInstanceOf(SqlCompilationError);
                    expect((thrown as SqlCompilationError).parameterName).toBe(null);
                }
            }
        });
    });
});
