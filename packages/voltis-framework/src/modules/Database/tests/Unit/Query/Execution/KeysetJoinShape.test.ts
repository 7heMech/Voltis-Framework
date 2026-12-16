import { describe, expect, test } from "bun:test";

import { KeysetJoinShape } from "#voltis/modules/Database/Query/Execution/Internal/KeysetJoinShape";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { archive, notes, posts, teams, users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { or } from "#voltis/modules/Database/Query/Helpers/or";
import type { SelectStatementNode, SetOperationNode } from "#voltis/modules/Database/Query/Ast/StatementNode";
import type { SourceLike } from "#voltis/modules/Database/Query/Builders/Types/SourceLike";

/**
 * A keyset walk compares one KEY per row, so a join that fans out
 * breaks it: once user 7 has three posts, the base table's primary key
 * is no longer unique per result row and the rows past the boundary
 * are silently dropped. This resolver decides which joins a walk can
 * key, and refuses the rest by NAME with the rewrite that works.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

/** A select builder's node is typed as a select OR a set operation; every query here is the former. */
function shapeOf(
    node: SelectStatementNode | SetOperationNode,
    sources: readonly SourceLike[],
    verb: string = "paginate()"
): KeysetJoinShape
{
    return KeysetJoinShape.resolve(verb, node as SelectStatementNode, sources);
}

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

    throw new Error("expected the resolve to throw QueryBuildError, but it returned");
}

describe("KeysetJoinShape", () => {
    describe("a query with no join", () => {
        test("resolves to an empty shape — nothing to make unique and nothing nullable", () => {
            const shape = shapeOf(builders.from(posts).node, [posts]);

            expect(shape.joinedTieBreakers).toEqual([]);
            expect(shape.isNullable("posts")).toBe(false);
        });
    });

    describe("joins a walk CAN key", () => {
        test("Regression: an inner join appends the joined table's primary key, so the key tuple stays unique per result row", () => {
            // Without it, a walk over a fanned-out join dropped every
            // row past the boundary's own — no error, just fewer rows
            // than the query matched.
            const joined = builders.from(posts).innerJoin(users, posts.userId.eq(users.id as never));
            const shape = shapeOf(joined.node, [posts, users]);

            expect(shape.joinedTieBreakers.map((column) => `${column.$table}.${column.$column}`)).toEqual(["users.id"]);
        });

        test("a cross join appends the same tie-breaker — it fans out hardest of all", () => {
            const shape = shapeOf(builders.from(posts).crossJoin(users).node, [posts, users]);

            expect(shape.joinedTieBreakers).toHaveLength(1);
        });

        test("a LEFT join that pins the joined table's whole primary key is to-one, so it needs no tie-breaker", () => {
            const joined = builders.from(posts).leftJoin(users, posts.userId.eq(users.id as never));
            const shape = shapeOf(joined.node, [posts, users]);

            expect(shape.joinedTieBreakers).toEqual([]);
        });

        test("a left join makes its own alias nullable, and leaves the base side alone", () => {
            const joined = builders.from(posts).leftJoin(users, posts.userId.eq(users.id as never));
            const shape = shapeOf(joined.node, [posts, users]);

            expect(shape.isNullable("users")).toBe(true);
            expect(shape.isNullable("posts")).toBe(false);
        });

        test("an alias the query never joined is not nullable — absence is not nullability", () => {
            expect(shapeOf(builders.from(posts).node, [posts]).isNullable("nobody")).toBe(false);
        });
    });

    describe("joins a walk cannot key", () => {
        test("a left join whose on() pins a NON-key column is refused — it can fan out", () => {
            const joined = builders.from(posts).leftJoin(users, posts.title.eq(users.email as never));
            const error = captureQueryBuildError(() => shapeOf(joined.node, [posts, users]));

            expect(error.message).toContain("cannot walk the left join to 'users'");
            expect(error.message).toContain("does not pin every column of 'users's primary key");
            expect(error.message).toContain("join on the primary key (a belongs-to join)");
        });

        test("an `or` pins NOTHING — only equalities the condition asserts unconditionally count", () => {
            const joined = builders.from(posts).leftJoin(
                users,
                or(posts.userId.eq(users.id as never), posts.title.eq("x")) as never
            );

            expect(captureQueryBuildError(() => shapeOf(joined.node, [posts, users])).message)
                .toContain("does not pin every column of 'users's primary key");
        });

        test("a RIGHT join is refused — it puts NULLs on the base side, whose key the walk compares", () => {
            const joined = builders.from(posts).rightJoin(users, posts.userId.eq(users.id as never));
            const error = captureQueryBuildError(() => shapeOf(joined.node, [posts, users]));

            expect(error.message).toContain("cannot walk the right join to 'users'");
            expect(error.message).toContain("write it as a left join from 'users'");
        });

        test("a FULL join is refused — neither side is preserved, so no key can be NULL-free", () => {
            const joined = builders.from(posts).fullJoin(users, posts.userId.eq(users.id as never));
            const error = captureQueryBuildError(() => shapeOf(joined.node, [posts, users]));

            expect(error.message).toContain("neither side is preserved");
            expect(error.message).toContain("use paginateByOffset()");
        });

        test("a LATERAL join is refused — it can produce several rows per row of the sources before it", () => {
            const joined = builders.from(posts).innerJoinLateral(users, posts.userId.eq(users.id as never) as never);
            const error = captureQueryBuildError(() => shapeOf(joined.node, [posts, users]));

            expect(error.message).toContain("cannot walk the lateral join to 'users'");
            expect(error.message).toContain("move the join into a named query");
        });

        test("a joined table with NO primary key is refused — there is no key to make its rows unique", () => {
            const joined = builders.from(posts).innerJoin(notes, posts.title.eq(notes.body as never));

            expect(captureQueryBuildError(() => shapeOf(joined.node, [posts, notes])).message)
                .toContain("needs a primary key on 'notes' to make a joined row unique");
        });

        test("a query whose FIRST source is a named query cannot be keyed once it joins — the base primary key leads the walk's key", () => {
            const recent = builders.from(archive).select(archive.id, archive.teamId).as("recent");
            const recentColumns = recent as never as { readonly teamId: never };
            const joined = builders.from(recent as never).innerJoin(teams, teams.id.eq(recentColumns.teamId) as never);
            const error = captureQueryBuildError(() => shapeOf(joined.node, [recent as never, teams], "chunk()"));

            expect(error.message).toContain("chunk() needs a declared table as the query's first source when it joins — its primary key leads the walk's key");
            expect(error.message).toContain("a named query's uniqueness cannot be verified");
        });

        test("a joined NAMED QUERY is refused — its uniqueness cannot be verified", () => {
            const recent = builders.from(archive).select(archive.id).as("recent");
            const joined = builders.from(posts).innerJoin(
                recent as never,
                posts.userId.eq((recent as never as { id: never }).id) as never
            );
            const error = captureQueryBuildError(() => shapeOf(joined.node, [posts, recent as never]));

            expect(error.message).toContain("a named query or values source has no primary key the walk can verify as unique");
        });
    });

    describe("the verb leads every refusal", () => {
        test.each([
            ["paginate()"],
            ["chunk()"],
        ])("%s names itself, so the message points at the call the caller made", (verb) => {
            const joined = builders.from(posts).fullJoin(users, posts.userId.eq(users.id as never));

            expect(captureQueryBuildError(() => shapeOf(joined.node, [posts, users], verb)).message).toStartWith(
                `The query cannot be built: ${verb} cannot walk the full join`
            );
        });
    });
});
