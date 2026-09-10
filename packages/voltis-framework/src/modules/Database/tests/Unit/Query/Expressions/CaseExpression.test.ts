import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { caseWhen } from "@voltis/modules/Database/Query/Helpers/caseWhen";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";

/**
 * `caseWhen()` chooses its family from the first branch that is an
 * expression, so a guard on that one branch alone would let an
 * encrypted column into any other. Every branch value is therefore
 * checked at the call that supplies it — including a case with no
 * `else()`, which never reaches the family factory at all.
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

describe("CaseExpression", () => {
    describe("the node it builds", () => {
        test("carries one branch per when, in order, with the else value last", () => {
            const expression = caseWhen(users.active.eq(true), "yes").when(users.plan.eq("pro"), "maybe").else("no");
            const node = expression.node as { readonly kind: string; readonly branches: readonly unknown[]; readonly otherwise: unknown };

            expect(node.kind).toBe("case");
            expect(node.branches).toHaveLength(2);
            expect(node.otherwise).toMatchObject({ kind: "bind", value: "no" });
        });

        test("without else() the otherwise arm is absent — the server answers NULL, which is what SQL means", () => {
            const node = caseWhen(users.active.eq(true), "yes").node as { readonly otherwise: unknown };

            expect(node.otherwise).toBeNull();
        });

        test("a branch value may be an expression, whose aliases are carried", () => {
            expect(caseWhen(users.active.eq(true), users.email as never).referencedAliases).toEqual(["users"]);
        });
    });

    describe("every branch value is judged, not only the family source", () => {
        test.each([
            ["caseWhen", (): unknown => caseWhen(users.active.eq(true), users.journal as never)],
            ["when", (): unknown => caseWhen(users.active.eq(true), "a").when(users.active.eq(false), users.journal as never)],
            ["else", (): unknown => caseWhen(users.active.eq(true), "a").else(users.journal as never)],
        ])("%s() refuses an encrypted branch value, naming the call that supplied it", (verb, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`${verb}() cannot take the encrypted column 'journal' of 'users'`);
            expect(error.message).toContain("the database holds only its ciphertext");
        });

        test("a case with NO else refuses its encrypted branch too — the family factory is never reached there", () => {
            expect(captureQueryBuildError(() => caseWhen(users.active.eq(true), users.journal as never)).message)
                .toContain("caseWhen() cannot take");
        });

        test.each([
            ["caseWhen", (): unknown => caseWhen(users.active.eq(true), undefined as never)],
            ["when", (): unknown => caseWhen(users.active.eq(true), "a").when(users.active.eq(false), undefined as never)],
            ["else", (): unknown => caseWhen(users.active.eq(true), "a").else(undefined as never)],
        ])("%s() names itself when the branch value is not a database value", (verb, work) => {
            const error = captureQueryBuildError(work);

            expect(error.message).toContain(`the value given to ${verb}() is undefined, not a database value`);
        });

        test("null is a legal branch value — a case arm may answer NULL deliberately", () => {
            expect(caseWhen(users.active.eq(true), null as never).node).toMatchObject({ kind: "case" });
        });
    });
});
