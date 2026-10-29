import { describe, expect, test } from "bun:test";

import { IsolationLevel } from "@voltis/modules/Database/Types/IsolationLevel";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import type { TransactionBeginModes } from "@voltis/modules/Database/Types/TransactionBeginModes";

const dialect = new PostgresDialect();

/** The nothing-requested baseline every begin-recipe case varies from. */
const NO_MODES: TransactionBeginModes = {
    isolation: null,
    readOnly: false,
    deferrable: false,
    statementTimeoutMs: null,
    lockTimeoutMs: null,
    idleInTransactionTimeoutMs: null,
};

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

    describe("composeBeginStatements — the begin recipe", () => {
        test("an optionless transaction composes to EXACTLY one bare begin — the most-executed path", () => {
            // Session defaults apply, so the recipe must add nothing: a
            // second statement or a stray mode keyword here would tax
            // every default transaction the framework ever runs.
            expect(dialect.composeBeginStatements(NO_MODES)).toEqual([{ text: "begin", parameters: [] }]);
        });

        test("each isolation level splices its union value verbatim as the keyword text", () => {
            expect(dialect.composeBeginStatements({ ...NO_MODES, isolation: IsolationLevel.ReadCommitted })[0]?.text)
                .toBe("begin isolation level read committed");
            expect(dialect.composeBeginStatements({ ...NO_MODES, isolation: IsolationLevel.RepeatableRead })[0]?.text)
                .toBe("begin isolation level repeatable read");
            expect(dialect.composeBeginStatements({ ...NO_MODES, isolation: IsolationLevel.Serializable })[0]?.text)
                .toBe("begin isolation level serializable");
        });

        test("readOnly: true adds the read only keyword; false adds NOTHING — absence leaves the session default in charge", () => {
            expect(dialect.composeBeginStatements({ ...NO_MODES, readOnly: true })[0]?.text).toBe("begin read only");
            expect(dialect.composeBeginStatements({ ...NO_MODES, readOnly: false })[0]?.text).toBe("begin");
        });

        test("the full deferrable report shape composes every keyword in mode order", () => {
            const [beginStatement] = dialect.composeBeginStatements({
                ...NO_MODES,
                isolation: IsolationLevel.Serializable,
                readOnly: true,
                deferrable: true,
            });

            expect(beginStatement?.text).toBe("begin isolation level serializable read only deferrable");
            expect(beginStatement?.parameters).toEqual([]);
        });

        test("each requested timeout becomes a set_config statement with the stringified integer as its ONE bind", () => {
            // SET LOCAL cannot take bind parameters; set_config with
            // is_local = true is its exact parameterised equivalent —
            // the value must travel as a bind, never as spliced text.
            const recipe = dialect.composeBeginStatements({
                ...NO_MODES,
                statementTimeoutMs: 5_000,
                lockTimeoutMs: 2_000,
                idleInTransactionTimeoutMs: 10_000,
            });

            expect(recipe.map((statement) => statement.text)).toEqual([
                "begin",
                "select set_config('statement_timeout', $1, true)",
                "select set_config('lock_timeout', $1, true)",
                "select set_config('idle_in_transaction_session_timeout', $1, true)",
            ]);
            expect(recipe.map((statement) => statement.parameters)).toEqual([[], ["5000"], ["2000"], ["10000"]]);
        });

        test("a timeout of 0 is a real value and emits its statement — Postgres's own 'disabled for this transaction'", () => {
            const recipe = dialect.composeBeginStatements({ ...NO_MODES, lockTimeoutMs: 0 });

            expect(recipe).toHaveLength(2);
            expect(recipe[1]?.parameters).toEqual(["0"]);
        });

        test("a null timeout emits nothing — null means leave the session setting untouched", () => {
            expect(dialect.composeBeginStatements({ ...NO_MODES, statementTimeoutMs: null })).toHaveLength(1);
        });

        test("begin always comes FIRST — set_config(…, true) is transaction-scoped and needs the open transaction", () => {
            const recipe = dialect.composeBeginStatements({ ...NO_MODES, statementTimeoutMs: 1 });

            expect(recipe[0]?.text.startsWith("begin")).toBe(true);
        });

        test("the isolation splice fails CLOSED — a value outside the keyword table throws instead of becoming BEGIN text", () => {
            // BEGIN takes no bind parameters, so the dialect itself is
            // the last line: an unknown value forced past the type
            // system must fail loud here, whoever calls it and however
            // the callers' validation evolves.
            let observedFailure: unknown = null;
            try
            {
                dialect.composeBeginStatements({ ...NO_MODES, isolation: "read uncommitted; drop table users" as IsolationLevel });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(SqlCompilationError);
            expect((observedFailure as SqlCompilationError).message).toContain("keyword table");
        });

        test.each(["__proto__", "constructor", "toString"])(
            "the isolation splice fails closed on the INHERITED key '%s' — prototype-chain lookups must not pierce the table",
            (inheritedKey) => {
                // Regression: a plain index probe resolves these
                // through Object.prototype — non-undefined values that
                // passed the gate and became garbage BEGIN text. The
                // gate must consult only the table's OWN rows.
                let observedFailure: unknown = null;
                try
                {
                    dialect.composeBeginStatements({ ...NO_MODES, isolation: inheritedKey as IsolationLevel });
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }

                expect(observedFailure).toBeInstanceOf(SqlCompilationError);
                expect((observedFailure as SqlCompilationError).message).toContain("keyword table");
            }
        );

        test("the engine's timeout ceiling is published on the dialect seam — the int32 setting maximum", () => {
            expect(dialect.maximumTimeoutSettingMs).toBe(2_147_483_647);
            expect(PostgresDialect.MAXIMUM_TIMEOUT_SETTING_MS).toBe(2_147_483_647);
        });
    });

    describe("the bind-parameter limit", () => {
        test("the most parameters one statement binds is published on the dialect seam — the largest 16-bit count", () => {
            expect(dialect.maximumBindParameters).toBe(65_535);
            expect(PostgresDialect.MAXIMUM_BIND_PARAMETERS).toBe(65_535);
        });
    });

    describe("the terminal and savepoint vocabulary", () => {
        test("commit and rollback compose as bare single statements with no binds", () => {
            expect(dialect.composeCommitStatement()).toEqual({ text: "commit", parameters: [] });
            expect(dialect.composeRollbackStatement()).toEqual({ text: "rollback", parameters: [] });
        });

        test("the savepoint trio escapes the framework-generated name through the identifier rules", () => {
            expect(dialect.composeSavepointStatement("voltis_savepoint_1").text)
                .toBe('savepoint "voltis_savepoint_1"');
            expect(dialect.composeRollbackToSavepointStatement("voltis_savepoint_1").text)
                .toBe('rollback to savepoint "voltis_savepoint_1"');
            expect(dialect.composeReleaseSavepointStatement("voltis_savepoint_1").text)
                .toBe('release savepoint "voltis_savepoint_1"');
        });

        test("savepoint statements carry no bind parameters — the escaped identifier is the whole variability", () => {
            expect(dialect.composeSavepointStatement("voltis_savepoint_2").parameters).toEqual([]);
            expect(dialect.composeRollbackToSavepointStatement("voltis_savepoint_2").parameters).toEqual([]);
            expect(dialect.composeReleaseSavepointStatement("voltis_savepoint_2").parameters).toEqual([]);
        });

        test("an adversarial savepoint name cannot escape its quoting — defence in depth under the generated-name contract", () => {
            // Names are framework-generated today; the escaping is what
            // keeps that a convention rather than a security boundary.
            expect(dialect.composeSavepointStatement('sp"; drop table users; --').text)
                .toBe('savepoint "sp""; drop table users; --"');
        });
    });
});
