import { describe, expect, test } from "bun:test";

import { LockStrength } from "@voltis/modules/Database/Types/LockStrength";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { archive, teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { excluded } from "@voltis/modules/Database/Query/Helpers/excluded";
import { mergeAction } from "@voltis/modules/Database/Query/Helpers/mergeAction";
import { now } from "@voltis/modules/Database/Query/Helpers/now";

/**
 * The write statements, golden. Two facts beyond the text are pinned
 * here because they ride the compiled statement and nothing else
 * carries them: which binds hold an encrypted column's plaintext (by
 * 1-based position, for the execution boundary to encrypt), and which
 * lock a statement declared (for the connection to refuse it outside a
 * transaction).
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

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
});
