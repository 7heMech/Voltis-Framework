import { describe, expect, test } from "bun:test";

import { PostgresDialect } from "#voltis/modules/Database/Sql/PostgresDialect";
import { RawSqlCompiler } from "#voltis/modules/Database/Sql/RawSqlCompiler";
import { SqlCompilationError } from "#voltis/modules/Database/Errors/SqlCompilationError";
import type { NamedQueryParameters } from "#voltis/modules/Database/Types/QueryParameters";

const compiler = new RawSqlCompiler(new PostgresDialect());

/**
 * Runs a compilation expected to fail and hands back the thrown
 * `SqlCompilationError` so each case can pin WHICH validator fired —
 * a bare "it threw" would pass for the wrong rejection path.
 */
function captureCompilationError(compileCall: () => unknown): SqlCompilationError
{
    try
    {
        compileCall();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(SqlCompilationError);

        return thrown as SqlCompilationError;
    }

    throw new Error("expected the compilation to throw SqlCompilationError, but it returned");
}

describe("RawSqlCompiler", () => {
    describe("no-parameters mode", () => {
        test("compiles verbatim with zero binds — even a :name in the text is left untouched", () => {
            // Without a parameters argument there is no named mode to
            // enter: the text is the caller's contract, verbatim.
            const statement = compiler.compile("select :name from t");

            expect(statement.text).toBe("select :name from t");
            expect(statement.parameters).toEqual([]);
        });
    });

    describe("positional mode (array parameters)", () => {
        test("passes the text through verbatim and the binds in order", () => {
            const statement = compiler.compile("select * from t where a = $1 and b = $2", [true, 5]);

            expect(statement.text).toBe("select * from t where a = $1 and b = $2");
            expect(statement.parameters).toEqual([true, 5]);
        });

        test("null is a legal bind — SQL NULL travels as null, never as undefined", () => {
            const statement = compiler.compile("select $1", [null]);

            expect(statement.parameters).toEqual([null]);
        });

        test("an undefined element fails loud naming its 1-based placeholder", () => {
            const error = captureCompilationError(() =>
                compiler.compile("select $1, $2", [1, undefined as never])
            );

            expect(error.message).toBe("Positional parameter $2 is undefined — use null for SQL NULL.");
        });

        test("an array HOLE is the same undefined smuggle — caught and named identically", () => {
            // A sparse array's missing index reads back as undefined;
            // building the hole programmatically keeps the fixture an
            // honest hole rather than an explicit undefined literal.
            const parametersWithHole: number[] = [1];
            parametersWithHole[2] = 3;

            const error = captureCompilationError(() =>
                compiler.compile("select $1, $2, $3", parametersWithHole)
            );

            expect(error.message).toContain("Positional parameter $2 is undefined");
        });
    });

    describe("named mode (object parameters)", () => {
        test("rewrites :name placeholders to dialect $n binds in first-occurrence order, not key order", () => {
            const statement = compiler.compile("select :b, :a from t", { a: 1, b: 2 });

            expect(statement.text).toBe("select $1, $2 from t");
            expect(statement.parameters).toEqual([2, 1]);
        });

        test("a duplicated :name reuses ONE bind — the value travels once", () => {
            const statement = compiler.compile(
                "select * from users where tenant_id = :tenantId and active = :active and parent = :tenantId",
                { tenantId: 7, active: true }
            );

            expect(statement.text).toBe(
                "select * from users where tenant_id = $1 and active = $2 and parent = $1"
            );
            expect(statement.parameters).toEqual([7, true]);
        });

        test(":: casts are untouched in the rewritten text — before, between, and inside strings", () => {
            const statement = compiler.compile(
                "select :id::int, 'a::b' as lit, total::text from t where x = :id",
                { id: 42 }
            );

            expect(statement.text).toBe("select $1::int, 'a::b' as lit, total::text from t where x = $1");
            expect(statement.parameters).toEqual([42]);
        });

        test("placeholders inside strings, quoted identifiers, dollar-quotes and E-strings never bind", () => {
            const statement = compiler.compile(
                "select ':fake' as a, \":fake\" as b, $tag$ :fake $tag$ as c, E'it\\':fake' as d, :real as e",
                { real: 1 }
            );

            expect(statement.parameters).toEqual([1]);
            // The quoted bodies come through byte-for-byte.
            expect(statement.text).toContain("$tag$ :fake $tag$");
            expect(statement.text).toContain("':fake'");
        });

        test("placeholders inside line and nested block comments never bind", () => {
            const statement = compiler.compile(
                "select :real -- line :fake\n/* block :fake /* nested :fake */ still */ from t",
                { real: 9 }
            );

            expect(statement.parameters).toEqual([9]);
        });

        test("the documented arr[1:n] wart compiles the slice bound as a bind, splicing mid-token", () => {
            // Companion to the lexer's wart pin: this is what the
            // rewrite actually emits when the wart fires.
            const statement = compiler.compile("select arr[1:n] from t", { n: 3 });

            expect(statement.text).toBe("select arr[1$1] from t");
            expect(statement.parameters).toEqual([3]);
        });

        test("null is a legal named value — bound as SQL NULL", () => {
            const statement = compiler.compile("update t set note = :note", { note: null });

            expect(statement.parameters).toEqual([null]);
        });

        test("an emoji in a literal leaves every later placeholder span exact — the rewrite never shears a surrogate pair", () => {
            const statement = compiler.compile("select '🙂 café' as label where id = :id", { id: 1 });

            expect(statement.text).toBe("select '🙂 café' as label where id = $1");
            expect(statement.parameters).toEqual([1]);
        });
    });

    describe("named mode key matching — Object.hasOwn semantics", () => {
        test("a key inherited from the prototype does not satisfy a placeholder — own properties only", () => {
            const prototypeCarrier = Object.create({ fromProto: 1 }) as NamedQueryParameters;

            const error = captureCompilationError(() => compiler.compile("select :fromProto", prototypeCarrier));

            expect(error.message).toContain("Named parameter :fromProto has no matching key");
            expect(error.parameterName).toBe("fromProto");
        });

        test("a key literally named hasOwnProperty binds normally — the lookup never calls a method off the object", () => {
            const statement = compiler.compile("select :hasOwnProperty", { hasOwnProperty: 5 });

            expect(statement.text).toBe("select $1");
            expect(statement.parameters).toEqual([5]);
        });

        test("a key literally named __proto__ binds normally when it is a genuine own property", () => {
            // A computed key creates an own property; the plain-literal
            // form would instead hit the prototype setter.
            const parameters = { ["__proto__"]: 7 } as unknown as NamedQueryParameters;
            const statement = compiler.compile("select :__proto__", parameters);

            expect(statement.text).toBe("select $1");
            expect(statement.parameters).toEqual([7]);
        });
    });

    describe("named mode failure paths — each pinned to its own validator", () => {
        test("a placeholder with no matching key fails naming the placeholder and listing the provided keys", () => {
            const error = captureCompilationError(() =>
                compiler.compile("select :missing from t", { present: 1 })
            );

            expect(error.message).toContain("Named parameter :missing has no matching key");
            expect(error.message).toContain("Keys provided: present.");
            expect(error.parameterName).toBe("missing");
        });

        test("an empty parameters object reports the provided keys as '(none)'", () => {
            const error = captureCompilationError(() => compiler.compile("select :missing from t", {}));

            expect(error.message).toContain("Keys provided: (none).");
        });

        test("a key with no matching placeholder fails naming the unused key", () => {
            const error = captureCompilationError(() =>
                compiler.compile("select :used from t", { used: 1, unused: 2 })
            );

            expect(error.message).toContain("Parameters key 'unused' has no matching :unused placeholder");
            expect(error.parameterName).toBe("unused");
        });

        test("an undefined value fails loud naming the parameter — undefined is a bug, not a NULL", () => {
            const parameters = { bad: undefined } as unknown as NamedQueryParameters;
            const error = captureCompilationError(() => compiler.compile("select :bad from t", parameters));

            expect(error.message).toBe("Named parameter :bad is undefined — use null for SQL NULL.");
            expect(error.parameterName).toBe("bad");
        });

        test("mixing $n placeholders with named mode fails loud, echoing the offending statement", () => {
            const mixedSql = "select $1 where a = :name";
            const error = captureCompilationError(() => compiler.compile(mixedSql, { name: 1 }));

            expect(error.message).toContain("mixes positional ($n) placeholders with named-parameter mode");
            expect(error.message).toContain(`Statement: ${mixedSql}`);
        });

        test("failure messages carry key NAMES only — a sentinel value never appears in any of them", () => {
            // The redaction invariant at the compilation boundary:
            // values may be PII or secrets; messages name keys alone.
            const sentinelSecret = "SENTINEL-SECRET-VALUE";

            const missingKeyError = captureCompilationError(() =>
                compiler.compile("select :missing", { present: sentinelSecret })
            );
            const unusedKeyError = captureCompilationError(() =>
                compiler.compile("select :used", { used: sentinelSecret, unused: sentinelSecret })
            );

            expect(missingKeyError.message).not.toContain(sentinelSecret);
            expect(unusedKeyError.message).not.toContain(sentinelSecret);
        });
    });

    describe("compileEnsuringReturningClause — the …Returning verbs' append rule", () => {
        test("a statement without a returning clause gains exactly '\\nreturning *' — fresh line, lowercase, star", () => {
            const statement = compiler.compileEnsuringReturningClause(
                "insert into users (name) values (:name)",
                { name: "Ada" }
            );

            expect(statement.text).toBe("insert into users (name) values ($1)\nreturning *");
            expect(statement.parameters).toEqual(["Ada"]);
        });

        test("a caller-written returning clause is respected in any case — that is how columns are narrowed", () => {
            const lowercase = compiler.compileEnsuringReturningClause(
                "insert into users (name) values (:name) returning id",
                { name: "Ada" }
            );
            const uppercase = compiler.compileEnsuringReturningClause(
                "insert into t (a) values (1) RETURNING a"
            );

            expect(lowercase.text).toBe("insert into users (name) values ($1) returning id");
            expect(uppercase.text).toBe("insert into t (a) values (1) RETURNING a");
        });

        test("exactly one trailing semicolon is stripped before the append", () => {
            const statement = compiler.compileEnsuringReturningClause("insert into t (a) values (1);");

            expect(statement.text).toBe("insert into t (a) values (1)\nreturning *");
        });

        test("with a doubled trailing semicolon only the final one is stripped — the rule removes one, deliberately", () => {
            const statement = compiler.compileEnsuringReturningClause("insert into t (a) values (1);;");

            expect(statement.text).toBe("insert into t (a) values (1);\nreturning *");
        });

        test("a semicolon-then-comment tail keeps the comment and puts returning on a fresh line — the comment cannot swallow it", () => {
            const statement = compiler.compileEnsuringReturningClause("insert into t (a) values (1); -- done");

            expect(statement.text).toBe("insert into t (a) values (1) -- done\nreturning *");
        });

        test("a semicolon inside a string is content — never stripped", () => {
            const statement = compiler.compileEnsuringReturningClause("insert into t (a) values ('a;b')");

            expect(statement.text).toBe("insert into t (a) values ('a;b')\nreturning *");
        });

        test("a CTE-body returning never suppresses the append — the OUTER statement still receives its returning *", () => {
            // Regression: the scan once reported a returning token
            // wherever it sat, so CTE-wrapped writes got no outer
            // append and the …Returning verbs silently produced zero
            // rows. Only a TOP-LEVEL returning is the statement's own.
            const cteSql = "with moved as (delete from a where a.id = 1 returning *) insert into b select * from moved";
            const statement = compiler.compileEnsuringReturningClause(cteSql);

            expect(statement.text).toBe(`${cteSql}\nreturning *`);
        });

        test("an outer returning written after a CTE is respected — the append rule only fills genuine absence", () => {
            const cteSql = "with moved as (delete from a returning *) insert into b select * from moved returning id";
            const statement = compiler.compileEnsuringReturningClause(cteSql);

            expect(statement.text).toBe(cteSql);
        });

        test("the select-read-back CTE idiom is left untouched — a top-level select cannot carry returning", () => {
            // Regression: when returning detection went depth-aware,
            // this sibling idiom — the one Postgres's own docs lead
            // with — lost its suppression: the CTE body's returning no
            // longer counted, and the append bolted `returning *` onto
            // the outer select (42601 at the server). The rule keys on
            // the top-level COMMAND as well as the token: select-
            // natured statements never receive the append.
            const cteSql = "with ins as (insert into t (a) values (1) returning id) select * from ins";
            const statement = compiler.compileEnsuringReturningClause(cteSql);

            expect(statement.text).toBe(cteSql);
        });

        test("update- and delete-bodied CTEs read back with select are untouched — every dml flavour of the idiom", () => {
            const updateShape = "with u as (update t set a = 1 returning *) select count(*) from u";
            const deleteShape = "with d as (delete from t where id = 1 returning *) select * from d";

            expect(compiler.compileEnsuringReturningClause(updateShape).text).toBe(updateShape);
            expect(compiler.compileEnsuringReturningClause(deleteShape).text).toBe(deleteShape);
        });

        test("a select-topped statement with NO returning token anywhere is untouched — the command rule does the work, not token absence", () => {
            const cteSql = "with recent as (select * from events) select count(*) from recent";
            const statement = compiler.compileEnsuringReturningClause(cteSql);

            expect(statement.text).toBe(cteSql);
        });

        test("plain select, values, and table statements are never appended to — select-natured commands return rows by nature", () => {
            expect(compiler.compileEnsuringReturningClause("select * from t").text).toBe("select * from t");
            expect(compiler.compileEnsuringReturningClause("values (1), (2)").text).toBe("values (1), (2)");
            expect(compiler.compileEnsuringReturningClause("table t").text).toBe("table t");
        });

        test("merge is returning-capable — a merge without its own returning still gains the append", () => {
            const mergeSql = "merge into t using s on t.id = s.id when matched then update set a = 1";
            const statement = compiler.compileEnsuringReturningClause(mergeSql);

            expect(statement.text).toBe(`${mergeSql}\nreturning *`);
        });

        test("an operator-topped or unresolvable statement still appends — a wrong guess fails loud at the server, never as a silent skip", () => {
            // `(select 1) union (select 2)` resolves to the operator
            // word `union`. Appending produces a server rejection that
            // names the problem; skipping would hand a caller who
            // mis-used a …Returning verb rows with no error at all.
            expect(compiler.compileEnsuringReturningClause("(select 1) union (select 2)").text)
                .toBe("(select 1) union (select 2)\nreturning *");
        });

        test("quoted identifiers named returning do NOT suppress the append — identifiers are not keyword tokens", () => {
            const statement = compiler.compileEnsuringReturningClause(
                'insert into "returning stuff" ("returning") values (1)'
            );

            expect(statement.text).toBe('insert into "returning stuff" ("returning") values (1)\nreturning *');
        });

        test("the word returning inside a string literal does not suppress the append", () => {
            const statement = compiler.compileEnsuringReturningClause("insert into t (a) values ('returning')");

            expect(statement.text.endsWith("\nreturning *")).toBe(true);
        });

        test("the append composes with positional mode — binds pass through around the appended clause", () => {
            const statement = compiler.compileEnsuringReturningClause("insert into t (a) values ($1);", [1]);

            expect(statement.text).toBe("insert into t (a) values ($1)\nreturning *");
            expect(statement.parameters).toEqual([1]);
        });
    });
});

describe("RawSqlCompiler — every bind is judged against the database value domain", () => {
    /**
     * The raw verbs are the one path that does not funnel through the
     * builder's operand check, so the same judge runs here: an ordering,
     * a builder or a promise reaching the driver would be serialised
     * into a JSON document rather than refused.
     */

    test.each([
        ["a promise", Promise.resolve(1), "a Promise", "await it before binding"],
        ["a class instance", new Map(), "an instance of a class", "an ordering, a builder or another class instance"],
        ["a function", (): void => undefined, "a function", "a bind takes a primitive"],
    ])("a positional parameter that is %s is refused, naming its 1-based placeholder", (_label, value, whatPhrase, remedyPhrase) => {
        const error = captureCompilationError(() => compiler.compile("select $1, $2", [1, value as never]));

        expect(error.message).toContain(`Positional parameter $2 is ${whatPhrase}, not a database value`);
        expect(error.message).toContain(remedyPhrase);
    });

    test("a NAMED parameter carries its own attribution alongside the same judgement", () => {
        const error = captureCompilationError(() =>
            compiler.compile("select :value", { value: Promise.resolve(1) as never } as unknown as NamedQueryParameters)
        );

        expect(error.message).toContain("Named parameter :value is a Promise, not a database value");
        expect(error.parameterName).toBe("value");
    });

    test("an array holding a non-value is refused as a whole — the elements travel together", () => {
        const error = captureCompilationError(() => compiler.compile("select $1", [[1, Promise.resolve(2)] as never]));

        expect(error.message).toContain("Positional parameter $1 is an array holding a non-value element, not a database value");
    });

    test.each([
        ["a string", "x"],
        ["a number", 1],
        ["a bigint", 1n],
        ["a boolean", true],
        ["null", null],
        ["bytes", new Uint8Array([1])],
        ["a nested array", [[1], [2]]],
        ["a plain object", { a: 1 }],
    ])("%s passes the judge and binds", (_label, value) => {
        expect(compiler.compile("select $1", [value as never]).parameters).toEqual([value as never]);
    });

    test("a null-prototype object is a plain document too, so it binds", () => {
        const document = Object.create(null) as Record<string, unknown>;

        document["a"] = 1;

        expect(compiler.compile("select $1", [document as never]).parameters).toEqual([document as never]);
    });

    test("undefined keeps its OWN message — absence is a different mistake from a wrong kind", () => {
        expect(captureCompilationError(() => compiler.compile("select $1", [undefined as never])).message)
            .toContain("is undefined — use null for SQL NULL");
    });
});
