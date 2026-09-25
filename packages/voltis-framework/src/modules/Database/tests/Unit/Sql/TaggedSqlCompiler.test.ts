import { describe, expect, test } from "bun:test";

import { IdentifierFragment } from "@voltis/modules/Database/Sql/IdentifierFragment";
import { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import { TaggedSqlCompiler } from "@voltis/modules/Database/Sql/TaggedSqlCompiler";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { SqlInterpolation } from "@voltis/modules/Database/Types/SqlInterpolation";

import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { archive, teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";

const compiler = new TaggedSqlCompiler(new PostgresDialect());

/** A tag function producing the raw fragment a tagged template yields. */
function fragmentOf(strings: TemplateStringsArray, ...values: SqlInterpolation[]): SqlFragment
{
    return new SqlFragment(strings, values);
}

describe("TaggedSqlCompiler", () => {
    describe("plain interpolations become binds", () => {
        test("each interpolation binds in template order with sequential dialect placeholders", () => {
            const statement = compiler.compile(fragmentOf`select * from t where a = ${1} and b = ${"two"}`);

            expect(statement.text).toBe("select * from t where a = $1 and b = $2");
            expect(statement.parameters).toEqual([1, "two"]);
        });

        test("adjacent interpolations emit adjacent placeholders — no separator is invented", () => {
            const statement = compiler.compile(fragmentOf`select ${1}${2}`);

            expect(statement.text).toBe("select $1$2");
            expect(statement.parameters).toEqual([1, 2]);
        });

        test("a template with no interpolations compiles to its text with zero binds", () => {
            const statement = compiler.compile(fragmentOf`select 1`);

            expect(statement.text).toBe("select 1");
            expect(statement.parameters).toEqual([]);
        });

        test("an empty template compiles to empty text with zero binds", () => {
            const statement = compiler.compile(fragmentOf``);

            expect(statement.text).toBe("");
            expect(statement.parameters).toEqual([]);
        });

        test("null binds as a parameter — SQL NULL is a value, not a compilation failure", () => {
            const statement = compiler.compile(fragmentOf`update t set note = ${null}`);

            expect(statement.text).toBe("update t set note = $1");
            expect(statement.parameters).toEqual([null]);
        });

        test("every DatabaseValue shape binds untouched — bigint, Date and Uint8Array keep their identity", () => {
            const preciseCount = 9_007_199_254_740_993n;
            const capturedAt = new Date("2026-08-21T12:00:00.000Z");
            const payloadBytes = new Uint8Array([1, 2, 3]);

            const statement = compiler.compile(
                fragmentOf`insert into t (a, b, c, d, e) values (${preciseCount}, ${capturedAt}, ${payloadBytes}, ${true}, ${"x"})`
            );

            expect(statement.text).toBe("insert into t (a, b, c, d, e) values ($1, $2, $3, $4, $5)");
            expect(statement.parameters[0]).toBe(preciseCount);
            expect(statement.parameters[1]).toBe(capturedAt);
            expect(statement.parameters[2]).toBe(payloadBytes);
            expect(statement.parameters[3]).toBe(true);
            expect(statement.parameters[4]).toBe("x");
        });

        test("an array is ONE bind — a Postgres array value for any($n), never an expanded IN-list", () => {
            const userIds = [1, 2, 3];
            const statement = compiler.compile(fragmentOf`select * from users where id = any(${userIds})`);

            expect(statement.text).toBe("select * from users where id = any($1)");
            expect(statement.parameters).toEqual([[1, 2, 3]]);
        });
    });

    describe("fragment splicing and renumbering", () => {
        test("a nested fragment splices inline, its binds continuing the shared numbering", () => {
            const inner = fragmentOf`b = ${2}`;
            const statement = compiler.compile(fragmentOf`select * from t where a = ${1} and ${inner} and c = ${3}`);

            expect(statement.text).toBe("select * from t where a = $1 and b = $2 and c = $3");
            expect(statement.parameters).toEqual([1, 2, 3]);
        });

        test("three levels of nesting number depth-first in text order", () => {
            const innermost = fragmentOf`c = ${3}`;
            const middle = fragmentOf`b = ${2} and ${innermost}`;
            const statement = compiler.compile(fragmentOf`select 1 where a = ${1} and ${middle} and d = ${4}`);

            expect(statement.text).toBe("select 1 where a = $1 and b = $2 and c = $3 and d = $4");
            expect(statement.parameters).toEqual([1, 2, 3, 4]);
        });

        test("the same fragment interpolated twice duplicates its binds — each splice re-walks it", () => {
            // Deliberate semantics: a fragment is a template, not a
            // shared bind — two splices mean two independent binds
            // carrying the same value.
            const shared = fragmentOf`x = ${9}`;
            const statement = compiler.compile(fragmentOf`select 1 where ${shared} or ${shared}`);

            expect(statement.text).toBe("select 1 where x = $1 or x = $2");
            expect(statement.parameters).toEqual([9, 9]);
        });

        test("an unconsumed PendingQuery splices via its source fragment without executing", () => {
            let executionCount = 0;
            const executor = (): Promise<DriverQueryResult> =>
            {
                executionCount += 1;

                return Promise.resolve({ rows: [], affectedCount: null, columnNames: [] });
            };
            const filter = new PendingQuery(fragmentOf`and active = ${true}`, compiler, executor);

            const statement = compiler.compile(
                fragmentOf`select * from users where id = ${7} ${filter} limit ${20}`
            );

            expect(statement.text).toBe("select * from users where id = $1 and active = $2 limit $3");
            expect(statement.parameters).toEqual([7, true, 20]);
            expect(executionCount).toBe(0);
        });

        test("the composite shape holds: array bind + spliced handle + dotted identifier + trailing bind", () => {
            const userIds = [1, 2, 3];
            const activeOnly = new PendingQuery(fragmentOf`and active = ${true}`, compiler, () =>
                Promise.resolve({ rows: [], affectedCount: null, columnNames: [] })
            );

            const statement = compiler.compile(
                fragmentOf`select * from users where id = any(${userIds}) ${activeOnly} order by ${new IdentifierFragment("user.email")} desc limit ${20}`
            );

            expect(statement.text).toBe(
                'select * from users where id = any($1) and active = $2 order by "user"."email" desc limit $3'
            );
            expect(statement.parameters).toEqual([[1, 2, 3], true, 20]);
        });
    });

    describe("identifier interpolations escape — they never bind", () => {
        test("an IdentifierFragment splices as a quoted identifier and adds no parameter", () => {
            const statement = compiler.compile(fragmentOf`select ${new IdentifierFragment("email")} from t`);

            expect(statement.text).toBe('select "email" from t');
            expect(statement.parameters).toEqual([]);
        });

        test("a dotted identifier qualifies per segment", () => {
            const statement = compiler.compile(fragmentOf`order by ${new IdentifierFragment("user.email")}`);

            expect(statement.text).toBe('order by "user"."email"');
        });

        test("an embedded double quote is doubled — the one escape double-quoting needs", () => {
            const statement = compiler.compile(fragmentOf`select ${new IdentifierFragment('we"ird')} from t`);

            expect(statement.text).toBe('select "we""ird" from t');
        });
    });

    describe("undefined interpolations fail loud", () => {
        test("an explicit undefined smuggled past the types is rejected naming the fix", () => {
            const values = [undefined] as unknown as SqlInterpolation[];
            const fragment = new SqlFragment(["select ", ""], values);

            expect(() => compiler.compile(fragment)).toThrow(SqlCompilationError);
            expect(() => compiler.compile(fragment)).toThrow(
                "A template interpolation is undefined — use null for SQL NULL."
            );
        });

        test("a HOLE in the values array is the same smuggle — a sparse array cannot reach the wire as an accidental NULL", () => {
            const sparseValues: SqlInterpolation[] = [];
            sparseValues.length = 1;
            const fragment = new SqlFragment(["select ", ""], sparseValues);

            expect(() => compiler.compile(fragment)).toThrow(SqlCompilationError);
        });
    });
});

describe("TaggedSqlCompiler — the splice protocol from the template side", () => {
    /**
     * A template and a builder can each contain the other, and both
     * drive the SAME splicer — so the numbering is one sequence
     * whichever composed which. What the template CANNOT do is
     * encrypt: it binds parameters as written, so a statement carrying
     * an encrypted column's plaintext is refused rather than sending
     * it in the clear.
     */

    const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

    test("Regression: an interpolated OR cannot escape the template's following tenant filter", () => {
        const search = users.name.eq("match").or(users.email.eq("match"));
        const compiled = compiler.compile(fragmentOf`select ${users.id} from ${users} where ${search} and ${users.teamId} = ${1}`);

        expect(compiled.text).toBe('select "users"."id" from "users" where ("users"."name" = $1 or "users"."email" = $2) and "users"."team_id" = $3');
        expect(compiled.parameters).toEqual(["match", "match", 1]);
    });

    test("a table reference writes its escaped name", () => {
        expect(compiler.compile(new SqlFragment(["select 1 from ", ""], [teams as never])).text)
            .toBe("select 1 from \"teams\"");
    });

    test("a schema-qualified table writes both parts", () => {
        const qualified = table("widgets", { id: serial().primaryKey() }, { schema: "app" });

        expect(compiler.compile(new SqlFragment(["select 1 from ", ""], [qualified as never])).text)
            .toBe("select 1 from \"app\".\"widgets\"");
    });

    test("a column set writes its columns comma-separated", () => {
        expect(compiler.compile(new SqlFragment(["select ", " from t"], [archive.$except(archive.teamId) as never])).text)
            .toBe("select \"archive\".\"id\", \"archive\".\"email\", \"archive\".\"plan\", \"archive\".\"created_at\" from t");
    });

    test("a column set that excludes everything is refused rather than splicing nothing", () => {
        const empty = archive.$except(archive.id, archive.email, archive.plan, archive.createdAt, archive.teamId);

        expect(() => compiler.compile(new SqlFragment(["select ", " from t"], [empty as never])))
            .toThrow("excludes every column — there is nothing to splice");
    });

    test("a column set still holding an encrypted column is refused — the template never decrypts", () => {
        expect(() => compiler.compile(new SqlFragment(["select ", " from t"], [users.$except(users.email) as never])))
            .toThrow("holds the encrypted column 'journal'");
    });

    test("a select builder splices inline, and a template value beside it shares ONE bind sequence", () => {
        const compiled = compiler.compile(
            new SqlFragment(["select ", " , ", ""], ["a" as never, builders.from(archive).select(archive.email) as never])
        );

        expect(compiled.text).toBe("select $1 , select \"archive\".\"email\" as \"email\" from \"archive\"");
        expect(compiled.parameters).toEqual(["a"]);
    });
});

describe("TaggedSqlCompiler — a spliced builder's lock rides by the top-level command", () => {
    const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

    function lockOf(fragment: SqlFragment): unknown
    {
        return compiler.compile(fragment).declaredLock;
    }

    test.each([
        ["a select", ["select * from (", ") x"]],
        ["a with-select", ["with a as (", ") select * from a"]],
    ])("%s carries the lock, so the connection can refuse it outside a transaction", (_label, strings) => {
        expect(lockOf(new SqlFragment(strings, [builders.from(archive).lockForUpdate() as never])))
            .toEqual({ strength: "update" });
    });

    test("an UNRESOLVABLE command carries it too — the fail-loud polarity", () => {
        expect(lockOf(new SqlFragment(["(", ")"], [builders.from(archive).lockForUpdate() as never])))
            .toEqual({ strength: "update" });
    });

    test("inside an insert the lock is NOT carried — the write's own nature decides how it routes", () => {
        expect(lockOf(new SqlFragment(["insert into t select * from (", ") x"], [builders.from(archive).lockForUpdate() as never])))
            .toBeUndefined();
    });

    test("a spliced builder with no lock declares none", () => {
        expect(lockOf(new SqlFragment(["select * from (", ") x"], [builders.from(archive) as never]))).toBeUndefined();
    });
});

describe("TaggedSqlCompiler — encrypted binds cannot be spliced", () => {
    const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

    test("a statement binding an encrypted column's plaintext is refused, naming the way that does encrypt", () => {
        const writeCte = builders.with(builders.insert(teams).values({ name: "a", journal: "secret" }).returning().as("ins")).from(users);

        expect(() => compiler.compile(new SqlFragment(["", ""], [writeCte as never])))
            .toThrow("cannot be spliced into a tagged template");
    });

    test("merely SELECTING an encrypted column splices fine — reading a token is not binding a plaintext", () => {
        expect(compiler.compile(new SqlFragment(["", ""], [builders.from(users).select(users.journal) as never])).text)
            .toBe("select \"users\".\"journal\" as \"journal\" from \"users\"");
    });
});
