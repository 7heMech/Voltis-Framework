import { describe, expect, test } from "bun:test";

import { ColumnSet } from "@voltis/modules/Database/Schema/ColumnSet";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { SPLICE_INTO } from "@voltis/modules/Database/Sql/SpliceProtocol";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
import { archive, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { SpliceSink } from "@voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlSpliceable } from "@voltis/modules/Database/Sql/SpliceProtocol";

/**
 * What `table.$except(...)` hands back: the table's remaining columns
 * in declaration order, expandable by the selection machinery and
 * spliceable into a tagged template as a comma-separated select list.
 * The template path never decrypts, so a set still holding an
 * encrypted column refuses to splice rather than writing a token into
 * a row typed as plaintext.
 */

const dialect = new PostgresDialect();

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

    throw new Error("expected the splice to throw QueryBuildError, but it returned");
}

function spliceOf(spliceable: SqlSpliceable): { readonly text: string; readonly parameters: readonly unknown[] }
{
    const sink: SpliceSink = { textPieces: [], parameters: [], declaredLock: null, encryptedParameters: [] };

    spliceable[SPLICE_INTO](sink, dialect);

    return { text: sink.textPieces.join(""), parameters: sink.parameters };
}

describe("ColumnSet", () => {
    describe("the set's contents", () => {
        test("keeps declaration order, whatever order the exclusions were listed in", () => {
            const set = archive.$except(archive.createdAt, archive.email);

            expect(set.$columns.map((column) => column.$column)).toEqual(["id", "plan", "teamId"]);
        });

        test("a column identifies itself by its PROPERTY name, while the splice writes the resolved SQL name", () => {
            const set = archive.$except(archive.id, archive.email, archive.plan, archive.createdAt);

            expect(set.$columns.map((column) => column.$column)).toEqual(["teamId"]);
            expect(spliceOf(set).text).toBe("\"archive\".\"team_id\"");
        });

        test("records the alias it was taken over, so the splice qualifies its columns by it", () => {
            const aliased = alias(archive, "a");

            expect(aliased.$except(aliased.email).$alias).toBe("a");
        });
    });

    describe("the splice protocol", () => {
        test("writes each remaining column, comma-separated and escaped, with no binds", () => {
            const set = archive.$except(archive.plan, archive.createdAt, archive.teamId);

            expect(spliceOf(set)).toEqual({ text: "\"archive\".\"id\", \"archive\".\"email\"", parameters: [] });
        });

        test("a single-column set writes no separator", () => {
            const set = archive.$except(archive.email, archive.plan, archive.createdAt, archive.teamId);

            expect(spliceOf(set).text).toBe("\"archive\".\"id\"");
        });

        test("an aliased set qualifies by the ALIAS, not the table name", () => {
            const aliased = alias(archive, "a");
            const set = aliased.$except(aliased.email, aliased.plan, aliased.createdAt, aliased.teamId);

            expect(spliceOf(set).text).toBe("\"a\".\"id\"");
        });

        test("a set that excludes every column is refused rather than splicing nothing", () => {
            const empty = new ColumnSet("archive", []);
            const error = captureQueryBuildError(() => spliceOf(empty));

            expect(error.message).toContain("the column set over 'archive' excludes every column — there is nothing to splice");
        });

        test("a set still holding an encrypted column refuses to splice, naming the column and the way out", () => {
            const error = captureQueryBuildError(() => spliceOf(users.$except(users.name)));

            expect(error.message).toContain("the column set over 'users' holds the encrypted column 'journal'");
            expect(error.message).toContain("a tagged template reads its ciphertext as it is and never decrypts");
            expect(error.message).toContain("exclude it with $except(...)");
        });

        test("the same set splices once every encrypted column is excluded", () => {
            const set = users.$except(users.journal, users.profile);

            expect(spliceOf(set).text).toContain("\"users\".\"email\"");
            expect(spliceOf(set).text).not.toContain("journal");
        });

        test("the emptiness guard runs BEFORE the encrypted one — an empty set names emptiness, not ciphertext", () => {
            const error = captureQueryBuildError(() => spliceOf(new ColumnSet("users", [])));

            expect(error.message).toContain("excludes every column");
            expect(error.message).not.toContain("encrypted");
        });
    });
});
