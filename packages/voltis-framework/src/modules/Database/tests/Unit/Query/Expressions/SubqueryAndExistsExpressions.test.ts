import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import { ExistsExpression } from "@voltis/modules/Database/Query/Expressions/ExistsExpression";
import { SubqueryExpression } from "@voltis/modules/Database/Query/Expressions/SubqueryExpression";
import { exists } from "@voltis/modules/Database/Query/Helpers/exists";
import { notExists } from "@voltis/modules/Database/Query/Helpers/notExists";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { SelectStatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";
import type { SubqueryLike } from "@voltis/modules/Database/Query/Expressions/Types/SubqueryLike";

/**
 * A subquery in expression position. What matters at this layer is
 * which aliases it leaves FREE: a correlated subquery references the
 * outer query's tables, and those references have to reach the outer
 * scope or the scope check would refuse a legal query. The builders
 * that produce these statements are pinned separately.
 */

/** A statement node standing in for a compiled subquery, so this layer is tested without a builder. */
function statementOver(alias: string): SelectStatementNode
{
    return {
        kind: "select",
        with: null,
        from: { kind: "table", name: alias, schema: null, alias, columns: [], primaryKey: [] },
        joins: [],
        projection: null,
        where: null,
        groupBy: [],
        having: null,
        windows: [],
        orderBy: [],
        limit: null,
        offset: null,
        distinct: null,
        lock: null,
    };
}

/** `exists()` takes anything that names its free aliases and its statement — the subquery expression is one such thing. */
function subqueryOver(alias: string, freeAliases: readonly string[]): SubqueryExpression<string, string> & SubqueryLike<string>
{
    return new SubqueryExpression(statementOver(alias), freeAliases, {
        family: ColumnFamily.Text,
        decode: DeclaredDecode.None,
    }) as SubqueryExpression<string, string> & SubqueryLike<string>;
}

describe("SubqueryExpression", () => {
    test("wraps the statement as a subquery node", () => {
        const subquery = subqueryOver("teams", []);

        expect(subquery.node).toMatchObject({ kind: "subquery" });
        expect(subquery.toSelectNode()).toMatchObject({ kind: "select" });
    });

    test("its references ARE its free aliases — what the outer query must resolve", () => {
        expect(subqueryOver("teams", ["users"]).referencedAliases).toEqual(["users"]);
        expect(subqueryOver("teams", ["users"]).freeAliases).toEqual(["users"]);
    });

    test("an uncorrelated subquery leaves nothing free", () => {
        expect(subqueryOver("teams", []).referencedAliases).toEqual([]);
    });

    test("carries the selected cell's family and decode, so it compares as that column would", () => {
        const numeric = new SubqueryExpression(statementOver("teams"), [], {
            family: ColumnFamily.Numeric,
            decode: DeclaredDecode.Number,
        });

        expect(numeric.family).toBe(ColumnFamily.Numeric);
        expect(numeric.decode).toBe(DeclaredDecode.Number);
    });

    test("carries cipher facts when the selected cell is an encrypted column's", () => {
        const cipherFacts = users.journal.encryption;

        if (cipherFacts === null)
        {
            throw new Error("the shared schema's journal column must declare cipher facts");
        }

        const encrypted = new SubqueryExpression(statementOver("teams"), [], {
            family: ColumnFamily.Encrypted,
            decode: DeclaredDecode.None,
            encryption: cipherFacts,
        });

        expect(encrypted.encryption).toEqual(users.journal.encryption);
    });

    test("is never never-null — a scalar subquery over no rows answers NULL", () => {
        expect(subqueryOver("teams", []).isNeverNull).toBe(false);
    });

    test("carries no default key, so a bare subquery must be named with as()", () => {
        expect(subqueryOver("teams", []).$as).toBeNull();
    });
});

describe("exists() and notExists()", () => {
    test("each wraps the subquery's statement under its own negation flag", () => {
        expect(exists(subqueryOver("teams", [])).node).toMatchObject({ kind: "exists", negated: false });
        expect(notExists(subqueryOver("teams", [])).node).toMatchObject({ kind: "exists", negated: true });
    });

    test("both are ALWAYS never-null — `exists` answers true or false, never unknown", () => {
        expect(exists(subqueryOver("teams", [])).isNeverNull).toBe(true);
        expect(notExists(subqueryOver("teams", [])).isNeverNull).toBe(true);
        expect(exists(subqueryOver("teams", []))).toBeInstanceOf(ExistsExpression);
    });

    test("the free aliases of a correlated subquery become the condition's references", () => {
        expect(exists(subqueryOver("teams", ["users"])).referencedAliases).toEqual(["users"]);
    });

    test("both are boolean, so they combine with and()/or() like any condition", () => {
        expect(exists(subqueryOver("teams", [])).family).toBe(ColumnFamily.Boolean);
    });
});
