import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { excluded } from "#voltis/modules/Database/Query/Helpers/excluded";
import { mergeAction } from "#voltis/modules/Database/Query/Helpers/mergeAction";
import { users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";

/**
 * `excluded()` names the row an upsert proposed; `mergeAction()` names
 * what a merge did to the row it is returning. Both are only legal
 * inside their own arm, which the grammar enforces — here the facts
 * each carries are pinned, including the cipher facts `excluded()` must
 * carry for an encrypted column's token to be copied rather than
 * re-encrypted.
 */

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

describe("excluded()", () => {
    test("names the proposed row's column and references no table — `excluded` is the arm's own pseudo-row", () => {
        const reference = excluded(users.email);

        expect(reference.node).toEqual({ kind: "excluded", column: "email" });
        expect(reference.referencedAliases).toEqual([]);
    });

    test("carries the column's family, so the arm's assignment is type-checked against the right one", () => {
        expect(excluded(users.email).family).toBe(ColumnFamily.Text);
        expect(excluded(users.loginCount).family).toBe(ColumnFamily.Numeric);
    });

    test("carries an encrypted column's CIPHER FACTS, which is what lets the token be copied rather than re-encrypted", () => {
        expect(excluded(users.journal).encryption).toEqual({
            purpose: "database.column:users.journal",
            plaintextKind: "text",
        });
    });

    test("names the SQL column rather than the property, since the arm is written in the database's terms", () => {
        expect(excluded(users.loginCount).node).toEqual({ kind: "excluded", column: "login_count" });
    });

    test("a derived expression is refused — only a column of the target has an excluded twin", () => {
        expect(captureQueryBuildError(() => excluded(users.loginCount.plus(1) as never)).message)
            .toContain("excluded() takes a column reference");
    });
});

describe("mergeAction()", () => {
    test("emits the merge-action node under its own default key", () => {
        expect(mergeAction().node).toEqual({ kind: "merge_action" });
        expect(mergeAction().$as).toBe("mergeAction");
    });

    test("is text and never-null — the server always says what it did", () => {
        expect(mergeAction().family).toBe(ColumnFamily.Text);
        expect(mergeAction().isNeverNull).toBe(true);
    });

    test("references no table — it describes the statement, not a row source", () => {
        expect(mergeAction().referencedAliases).toEqual([]);
    });
});
