import { describe, expect, test } from "bun:test";

import { ColumnSet } from "#voltis/modules/Database/Schema/ColumnSet";
import { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { SPLICE_INTO } from "#voltis/modules/Database/Sql/SpliceProtocol";
import { TableReference } from "#voltis/modules/Database/Schema/TableReference";
import { ValuesSource } from "#voltis/modules/Database/Schema/ValuesSource";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { valuesSource } from "#voltis/modules/Database/Schema/Helpers/valuesSource";

/**
 * The protocol's whole security argument is its KEY: a symbol cannot
 * arrive in data — no JSON body, no parsed value, no database row can
 * carry one — so implementing the protocol is a deliberate act, like
 * calling `unsafeRaw`. The `Symbol.for` registry is what lets the
 * framework bundle and a dynamically-imported workspace copy agree on
 * one key.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

describe("the splice protocol", () => {
    test("the key is the REGISTERED symbol, so two module copies resolve the same one", () => {
        expect(Symbol.keyFor(SPLICE_INTO)).toBe("voltis.framework.SpliceProtocol.spliceInto");
    });

    test("the key is a SYMBOL — a string key could be carried by data", () => {
        expect(typeof SPLICE_INTO).toBe("symbol");
    });

    test.each([
        ["an expression", (): unknown => users.email.eq("x")],
        ["a column reference", (): unknown => users.email],
        ["a table reference", (): unknown => users],
        ["a column set", (): unknown => users.$except(users.email)],
        ["a values source", (): unknown => valuesSource("v", { n: integer() }, [{ n: 1 }])],
        ["a select builder", (): unknown => builders.from(users)],
    ])("%s implements it", (_label, build) => {
        expect(typeof (build() as Record<symbol, unknown>)[SPLICE_INTO]).toBe("function");
    });

    test.each([
        ["the expression base", Expression.prototype as unknown],
        ["a table reference", TableReference.prototype as unknown],
        ["a column set", ColumnSet.prototype as unknown],
        ["a values source", ValuesSource.prototype as unknown],
    ])("%s carries it on its PROTOTYPE, so every instance has it", (_label, prototype) => {
        expect(typeof (prototype as Record<symbol, unknown>)[SPLICE_INTO]).toBe("function");
    });

    test("a JSON round trip LOSES it — no parsed body can arrive spliceable", () => {
        const roundTripped = JSON.parse(JSON.stringify({ [SPLICE_INTO]: "pretend", value: 1 })) as Record<symbol | string, unknown>;

        expect(SPLICE_INTO in roundTripped).toBe(false);
    });

    test("a plain value object never carries it, whatever its keys are named", () => {
        const impostor = { spliceInto: (): void => undefined, "Symbol(voltis.framework.SpliceProtocol.spliceInto)": true };

        expect(SPLICE_INTO in impostor).toBe(false);
    });
});
