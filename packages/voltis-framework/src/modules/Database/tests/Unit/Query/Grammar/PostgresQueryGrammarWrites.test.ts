import { describe, expect, test } from "bun:test";

import { LockStrength } from "#voltis/modules/Database/Types/LockStrength";
import { MergeMatch } from "#voltis/modules/Database/Query/Ast/MergeMatch";
import { PostgresDialect } from "#voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { QueryGrammarResolver } from "#voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { archive, teams, users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { excluded } from "#voltis/modules/Database/Query/Helpers/excluded";
import { mergeAction } from "#voltis/modules/Database/Query/Helpers/mergeAction";
import { now } from "#voltis/modules/Database/Query/Helpers/now";
import type { BindNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { InsertStatementNode, MergeStatementNode, StatementNode } from "#voltis/modules/Database/Query/Ast/StatementNode";

/**
 * The write statements, golden. Two facts beyond the text are pinned
 * here because they ride the compiled statement and nothing else
 * carries them: which binds hold an encrypted column's plaintext (by
 * 1-based position, for the execution boundary to encrypt), and which
 * lock a statement declared (for the connection to refuse it outside a
 * transaction).
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());
const grammar = QueryGrammarResolver.resolve(new PostgresDialect());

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

    throw new Error("expected the compilation to throw QueryBuildError, but it returned");
}

function bindOf(value: string): BindNode
{
    return { kind: "bind", value, castTo: null };
}

/** The one-row teams insert the builder produces, with one field overridden — a shape the builder itself would refuse to build. */
function teamsInsertWith(patch: Partial<InsertStatementNode>): InsertStatementNode
{
    return { ...builders.insert(teams).values({ name: "core" }).node, ...patch };
}

/** A merge whose one arm is hand-built; the builder validates an arm's columns and values together, the grammar re-checks them apart. */
function teamsMergeWithArm(action: MergeStatementNode["arms"][number]["action"]): StatementNode
{
    return {
        kind: "merge",
        with: null,
        target: teams.$toSourceNode(),
        source: archive.$toSourceNode(),
        on: teams.id.eq(archive.id as never).node,
        arms: [{ kind: "merge_arm", match: MergeMatch.NotMatched, condition: null, action }],
        returning: null,
    };
}

describe("PostgresQueryGrammar — writes", () => {
    describe("insert", () => {
        test("one row emits its column list and one values tuple", () => {
            const compiled = builders.insert(teams).values({ name: "core" }).toSql();

            expect(compiled.text).toBe("insert into \"teams\" (\"name\") values ($1)");
            expect(compiled.parameters).toEqual(["core"]);
        });

        test("several rows emit one tuple each, sharing the column list", () => {
            const compiled = builders.insert(teams).values([{ name: "a" }, { name: "b" }]).toSql();

            expect(compiled.text).toBe("insert into \"teams\" (\"name\") values ($1), ($2)");
            expect(compiled.parameters).toEqual(["a", "b"]);
        });

        test("returning() with no argument returns the target's OWN columns, never a star", () => {
            expect(builders.insert(teams).values({ name: "a" }).returning().toSql().text)
                .toBe("insert into \"teams\" (\"name\") values ($1) returning \"teams\".\"id\" as \"c0\", \"teams\".\"name\" as \"c1\", \"teams\".\"journal\" as \"c2\"");
        });

        test("returning() with a listed column returns only that column", () => {
            expect(builders.insert(teams).values({ name: "a" }).returning(teams.id).toSql().text)
                .toBe("insert into \"teams\" (\"name\") values ($1) returning \"teams\".\"id\" as \"c0\"");
        });
    });

    describe("on conflict", () => {
        test("do nothing names the conflict target", () => {
            expect(builders.insert(teams).values({ name: "a" }).onConflict(teams.id).doNothing().toSql().text)
                .toBe("insert into \"teams\" (\"name\") values ($1) on conflict (\"id\") do nothing");
        });

        test("do update reads the proposed row through excluded", () => {
            expect(
                builders.insert(teams).values({ name: "a" }).onConflict(teams.id).doUpdate({ set: { name: excluded(teams.name) } }).toSql().text
            ).toBe("insert into \"teams\" (\"name\") values ($1) on conflict (\"id\") do update set \"name\" = excluded.\"name\"");
        });
    });

    describe("update and delete", () => {
        test("update emits its assignments then its predicate", () => {
            const compiled = builders.update(teams).set({ name: "x" }).where(teams.id.eq(1)).toSql();

            expect(compiled.text).toBe("update \"teams\" set \"name\" = $1 where \"teams\".\"id\" = $2");
            expect(compiled.parameters).toEqual(["x", 1]);
        });

        test("delete emits its predicate", () => {
            expect(builders.delete(teams).where(teams.id.eq(1)).toSql().text)
                .toBe("delete from \"teams\" where \"teams\".\"id\" = $1");
        });
    });

    describe("merge", () => {
        test("emits its source, its on condition and one arm per when", () => {
            const compiled = builders
                .merge(teams)
                .using(archive, teams.id.eq(archive.id as never))
                .whenMatched()
                .thenUpdate({ name: "x" })
                .returning(mergeAction().as("action"))
                .toSql();

            expect(compiled.text).toBe(
                "merge into \"teams\" using \"archive\" on \"teams\".\"id\" = \"archive\".\"id\" " +
                "when matched then update set \"name\" = $1 returning merge_action() as \"c0\""
            );
        });
    });

    describe("truncate", () => {
        test("emits the bare statement, and its options when asked for", () => {
            expect(builders.truncate(teams).toSql().text).toBe("truncate table \"teams\"");
            expect(builders.truncate(teams, { restartIdentity: true, cascade: true }).toSql().text)
                .toBe("truncate table \"teams\" restart identity cascade");
        });
    });

    describe("encrypted binds are recorded by position", () => {
        test("an encrypted assignment is marked at its 1-BASED bind position, and its neighbours are not", () => {
            const compiled = builders.update(users).set({ journal: "secret", email: "a" }).where(users.id.eq(1)).toSql();

            expect(compiled.parameters).toEqual(["secret", "a", 1]);
            expect(compiled.encryptedParameters).toEqual([
                { index: 1, encryption: { purpose: "database.column:users.journal", plaintextKind: "text" } },
            ]);
        });

        test("the position follows the bind order, not the column order in the declaration", () => {
            const compiled = builders.insert(teams).values({ name: "core", journal: "note" }).toSql();

            expect(compiled.parameters).toEqual(["core", "note"]);
            expect(compiled.encryptedParameters).toEqual([
                { index: 2, encryption: { purpose: "database.column:teams.journal", plaintextKind: "text" } },
            ]);
        });

        test("a statement with no encrypted bind carries no marks at all", () => {
            expect(builders.insert(archive).values({ email: "a", createdAt: now() }).toSql().encryptedParameters).toBeUndefined();
        });
    });

    describe("a declared lock rides the compiled statement", () => {
        test.each([
            ["lockForUpdate", "for update", LockStrength.Update],
            ["lockForNoKeyUpdate", "for no key update", LockStrength.NoKeyUpdate],
            ["lockForShare", "for share", LockStrength.Share],
            ["lockForKeyShare", "for key share", LockStrength.KeyShare],
        ])("%s emits %p and records its strength", (verb, keyword, strength) => {
            const byVerb: Record<string, () => { toSql(): { readonly text: string; readonly declaredLock?: { readonly strength: string } } }> = {
                lockForUpdate: () => builders.from(teams).lockForUpdate(),
                lockForNoKeyUpdate: () => builders.from(teams).lockForNoKeyUpdate(),
                lockForShare: () => builders.from(teams).lockForShare(),
                lockForKeyShare: () => builders.from(teams).lockForKeyShare(),
            };

            const compiled = byVerb[verb]().toSql();

            expect(compiled.text).toContain(keyword);
            expect(compiled.declaredLock).toEqual({ strength });
        });

        test("the wait options emit after the strength", () => {
            expect(builders.from(teams).lockForUpdate({ noWait: true }).toSql().text).toContain("for update nowait");
            expect(builders.from(teams).lockForUpdate({ skipLocked: true }).toSql().text).toContain("for update skip locked");
        });

        test("`of` names the table the lock applies to", () => {
            expect(builders.from(teams).lockForShare({ of: [teams] }).toSql().text).toContain("for share of \"teams\"");
        });

        test("a select with no lock declares none, so the connection has nothing to refuse", () => {
            expect(builders.from(teams).toSql().declaredLock).toBeUndefined();
        });
    });

    describe("write shapes the builder cannot produce, refused at the grammar", () => {
        test("an insert with no column", () => {
            expect(captureQueryBuildError(() => grammar.compile(teamsInsertWith({ columns: [] }))).message)
                .toContain("an insert needs at least one column");
        });

        test.each([
            ["both a value list and a select", { select: builders.from(archive).select(archive.email).node as never }],
            ["neither a value list nor a select", { rows: null }],
        ])("an insert carrying %s is refused — it takes exactly one", (_label, patch) => {
            expect(captureQueryBuildError(() => grammar.compile(teamsInsertWith(patch as Partial<InsertStatementNode>))).message)
                .toContain("an insert takes exactly one of a value list or a select");
        });

        test("an insert with an empty row list", () => {
            expect(captureQueryBuildError(() => grammar.compile(teamsInsertWith({ rows: [] }))).message)
                .toContain("an insert needs at least one row");
        });

        test("an insert row whose arity disagrees with the column list, counting both", () => {
            expect(captureQueryBuildError(() => grammar.compile(teamsInsertWith({ rows: [[bindOf("a"), bindOf("b")]] }))).message)
                .toContain("an insert row holds 2 value(s) for 1 column(s)");
        });

        test("an on conflict target naming no column", () => {
            const onConflict = { kind: "on_conflict", target: { kind: "columns", columns: [] }, action: { kind: "do_nothing" } } as const;

            expect(captureQueryBuildError(() => grammar.compile(teamsInsertWith({ onConflict }))).message)
                .toContain("an on conflict target needs at least one column");
        });

        test("a do update arm with no conflict target — the server needs to know what the conflict arises on", () => {
            const onConflict = {
                kind: "on_conflict",
                target: null,
                action: { kind: "do_update", assignments: [{ kind: "assignment", column: "name", value: bindOf("x") }], where: null },
            } as const;

            expect(captureQueryBuildError(() => grammar.compile(teamsInsertWith({ onConflict }))).message)
                .toContain("on conflict … do update needs a conflict target — the columns or the constraint the conflict arises on");
        });

        test("an empty returning list — a returning clause with no item is not the same as no clause", () => {
            expect(captureQueryBuildError(() => grammar.compile(teamsInsertWith({ returning: [] }))).message)
                .toContain("returning needs at least one item");
        });

        test("an update with no assignment", () => {
            const update = { ...builders.update(teams).set({ name: "x" }).where(teams.id.eq(1)).node, assignments: [] };

            expect(captureQueryBuildError(() => grammar.compile(update)).message)
                .toContain("a set clause needs at least one assignment");
        });

        test("a merge insert action carrying values but no columns to put them in", () => {
            expect(captureQueryBuildError(() => grammar.compile(teamsMergeWithArm({ kind: "insert", columns: [], values: [bindOf("a")] }))).message)
                .toContain("a merge insert with values needs the columns they belong to");
        });

        test("a merge insert action whose values disagree with its columns in number", () => {
            expect(captureQueryBuildError(() => grammar.compile(teamsMergeWithArm({ kind: "insert", columns: ["name"], values: [bindOf("a"), bindOf("b")] }))).message)
                .toContain("a merge insert holds 2 value(s) for 1 column(s)");
        });

        test("a merge insert action with neither columns nor values emits `insert default values`", () => {
            expect(grammar.compile(teamsMergeWithArm({ kind: "insert", columns: [], values: [] })).statement.text)
                .toContain("when not matched then insert default values");
        });

        test("a truncate naming no table", () => {
            const truncate = { kind: "truncate", tables: [], restartIdentity: false, cascade: false } as const;

            expect(captureQueryBuildError(() => grammar.compile(truncate)).message)
                .toContain("a truncate needs at least one table");
        });
    });
});

describe("a statement binding more parameters than one PostgreSQL statement can carry", () => {
    /**
     * What the refusal says of a statement one parameter past the limit:
     * the count and the limit, and never a bound value.
     */
    const ONE_PAST_THE_LIMIT_REFUSAL =
        "The query cannot be built: the statement binds 65536 parameters, more than the 65535 one PostgreSQL statement can carry; " +
        "split it into several statements of at most 65535 parameters each";

    /** `count` new teams, each binding one parameter: its name. */
    function teamRows(count: number): readonly { readonly name: string }[]
    {
        return Array.from({ length: count }, (_, index) => ({ name: `team ${index + 1}` }));
    }

    test("an insert binding exactly 65,535 parameters compiles: the limit itself is allowed", () => {
        expect(builders.insert(teams).values(teamRows(65_535)).toSql().parameters).toHaveLength(65_535);
    });

    test("Regression: one parameter past the limit is refused as the statement compiles, naming the count and the limit and no value", () => {
        const refusal = captureQueryBuildError(() => builders.insert(teams).values(teamRows(65_536)).toSql());

        expect(refusal.message).toBe(ONE_PAST_THE_LIMIT_REFUSAL);
        expect(refusal.message).not.toContain("team 1");
    });

    test("every parameter of the statement counts, not only its rows: rows at the limit beside an upsert arm's bound value are refused", () => {
        const upsert = builders.insert(teams).values(teamRows(65_535)).onConflict(teams.id).doUpdate({ set: { name: "renamed" } });

        expect(captureQueryBuildError(() => upsert.toSql()).message).toBe(ONE_PAST_THE_LIMIT_REFUSAL);
    });

    test("an insert inside a select's WITH clause is counted with the select that runs it: the refusal is the whole statement's, whatever its kind", () => {
        const inserted = builders.insert(teams).values(teamRows(65_536)).returning(teams.id).as("inserted");

        expect(captureQueryBuildError(() => builders.with(inserted).from(inserted).select(inserted.id).toSql()).message)
            .toBe(ONE_PAST_THE_LIMIT_REFUSAL);
    });
});
