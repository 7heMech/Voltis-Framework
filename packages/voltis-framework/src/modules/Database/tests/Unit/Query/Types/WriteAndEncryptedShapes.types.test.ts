import { describe, expect, test } from "bun:test";

import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { archive, articles, posts, teams, users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { excluded } from "#voltis/modules/Database/Query/Helpers/excluded";
import { now } from "#voltis/modules/Database/Query/Helpers/now";
import { sum } from "#voltis/modules/Database/Query/Helpers/sum";

/**
 * The write surfaces and the ciphertext brand. Two rules carry the
 * weight: an assignable value is the NOMINAL expression class, so an
 * aliased expression — which is deliberately not one — cannot be
 * bound as data; and ciphertext carries a negative brand, so an
 * encrypted column cannot reach a position that would compare it or
 * land it on a plaintext column.
 *
 * The teeth are in `bun run typecheck`.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

/**
 * The merge every generated-column arm case is written against — the
 * target's own key matched on the source's.
 */
function mergeIntoArticles()
{
    return builders.merge(articles).using(posts, articles.id.eq(posts.id));
}

/** Never called: declared so the compiler checks each directive is still an error. */
function writeNegatives(): void
{
    // @ts-expect-error — a required column with no default must be supplied.
    builders.insert(archive).values({ email: "a" });

    // @ts-expect-error — a column the table does not declare.
    builders.insert(teams).values({ nope: 1 });

    // @ts-expect-error — a cell of the wrong type.
    builders.insert(teams).values({ name: 5 });

    // @ts-expect-error — undefined is never a value; omit the key instead.
    builders.insert(teams).values({ name: undefined });

    // @ts-expect-error — an ALIASED expression names a selected column and is not a value.
    builders.update(users).set({ loginCount: sum(users.loginCount).as("total") });

    // @ts-expect-error — a query object is not a value either.
    builders.update(teams).set({ name: builders.from(archive) });

    // @ts-expect-error — set() takes columns of the target.
    builders.update(teams).set({ email: "a" });

    // @ts-expect-error — increment() takes a numeric column.
    builders.update(users).increment(users.email, 1);

    // @ts-expect-error — decrement() takes a numeric column.
    builders.update(users).decrement(users.email, 1);
}

/** Never called: the write shapes a caller SHOULD be able to write. */
function writePositives(): void
{
    // Every optional key may be omitted; a required one supplied.
    builders.insert(archive).values({ email: "a", createdAt: now() });

    // An expression is assignable where its cell type fits.
    builders.update(users).set({ loginCount: users.loginCount.plus(1) });

    // null assigns SQL NULL on a nullable column.
    builders.update(users).set({ name: null });

    // excluded() of the same column is assignable in the arm.
    builders.insert(teams).values({ name: "a" }).onConflict(teams.id).doUpdate({ set: { name: excluded(teams.name) } });

    // The six conditional methods reach the write builders too.
    builders.update(teams).set({ name: "x" }).when(true, (query) => query.where(teams.id.eq(1)));
    builders.delete(teams).whenPresent(1, (query) => query.where(teams.id.eq(1)));
}

/** Never called: the ciphertext brand's own refusals. */
function ciphertextNegatives(): void
{
    // @ts-expect-error — an encrypted column cannot be compared by value.
    users.journal.eq("secret");

    // @ts-expect-error — nor can it be the OTHER side of a comparison.
    users.email.eq(users.journal);

    // @ts-expect-error — nor may a plaintext match against a subquery that selects it.
    users.email.in(builders.from(users).select(users.journal).single());

    // @ts-expect-error — excluded() of an encrypted column cannot land on a plaintext one.
    builders.insert(users).values({ email: "a" }).onConflict(users.id).doUpdate({ set: { email: excluded(users.journal) } });

    // @ts-expect-error — an encrypted column cannot be an on-conflict target: its ciphertext never collides.
    builders.insert(users).values({ email: "a" }).onConflict(users.journal);

    // @ts-expect-error — excluded() of an encrypted column carries the value, so it cannot be compared either.
    excluded(users.journal).eq("secret");

    // @ts-expect-error — nor ordered.
    excluded(users.journal).asc();

    // @ts-expect-error — a single() selecting an encrypted column cannot be compared on its own side.
    builders.from(users).select(users.journal).single().eq("secret");
}

/** Never called: what an encrypted column IS allowed to do. */
function ciphertextPositives(): void
{
    // Assignment is the one route a plaintext takes — the boundary
    // encrypts it before it is bound.
    builders.update(users).set({ journal: "secret" }).where(users.id.eq(1));

    // null assigns SQL NULL, with nothing to encrypt.
    builders.update(users).set({ journal: null }).where(users.id.eq(1));

    // excluded() of the SAME column copies the token the insert made.
    builders.insert(users).values({ email: "a", journal: "s" } as never).onConflict(users.id)
        .doUpdate({ set: { journal: excluded(users.journal) } });

    // Existence tests and projection are fine — neither reads the plaintext.
    builders.from(users).where(users.journal.isNotNull()).select(users.journal);
}

/**
 * Never called: a generated column has no write key, so every surface
 * that binds a value to a column refuses it at the call — the value
 * shapes and the column-listing shapes alike.
 */
function generatedColumnNegatives(): void
{
    // @ts-expect-error — a generated column has no write key: the identity key is not an insert value.
    builders.insert(articles).values({ title: "t", id: 1 });

    // @ts-expect-error — a generated column has no write key: a stored generation is not an insert value.
    builders.insert(articles).values({ title: "t", slug: "x" });

    // @ts-expect-error — a generated column has no write key: set() has no key for it.
    builders.update(articles).set({ slug: "x" });

    // @ts-expect-error — a generated column has no write key: the on-conflict arm's set has none either.
    builders.insert(articles).values({ title: "t" }).onConflict(articles.id).doUpdate({ set: { id: 1 } });

    // @ts-expect-error — a generated column has no write key: a merge's insert action is typed by $insert.
    mergeIntoArticles().whenNotMatched().thenInsert({ title: "t", slug: "s" });

    // @ts-expect-error — a generated column has no write key: a merge's update action is typed by $update.
    mergeIntoArticles().whenMatched().thenUpdate({ id: 2 });

    // @ts-expect-error — a generated column has no write key: increment() takes a writable numeric column.
    builders.update(articles).increment(articles.id);

    // @ts-expect-error — a generated column has no write key: decrement() takes a writable numeric column.
    builders.update(articles).decrement(articles.id);

    // @ts-expect-error — a generated column has no write key: columns() lists writable columns only.
    builders.insert(articles).columns(articles.id);

    // @ts-expect-error — a generated column has no write key: one generated column in the list refuses the call.
    builders.insert(articles).columns(articles.title, articles.slug);

    // @ts-expect-error — a generated column has no write key: doUpdateFromExcluded() copies writable columns only.
    builders.insert(articles).values({ title: "t" }).onConflict(articles.id).doUpdateFromExcluded(articles.id);
}

/** Never called: the write shapes a caller SHOULD be able to write beside the generated columns. */
function generatedColumnPositives(): void
{
    // The generated keys are simply omitted; the by-default identity
    // is a writable, optional key.
    builders.insert(articles).values({ title: "t" });
    builders.insert(articles).values({ title: "t", legacyNumber: 3 });
    builders.update(articles).set({ legacyNumber: 4 });

    // The adjustments take any writable numeric column, the by-default
    // identity included.
    builders.update(articles).increment(articles.score);
    builders.update(articles).increment(articles.legacyNumber);

    builders.insert(articles).columns(articles.title, articles.score);

    // An identity key is a legitimate conflict target: onConflict()
    // names a column, it does not write one.
    builders.insert(articles).values({ title: "t" }).onConflict(articles.id).doNothing();
    builders.insert(articles).values({ title: "t" }).onConflict(articles.id).doUpdateFromExcluded(articles.title);

    // And a read hands the generated values back.
    builders.insert(articles).values({ title: "t" }).returning(articles.id, articles.slug);
}

describe("the write and ciphertext shapes", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        expect(typeof writeNegatives).toBe("function");
        expect(typeof writePositives).toBe("function");
        expect(typeof ciphertextNegatives).toBe("function");
        expect(typeof ciphertextPositives).toBe("function");
        expect(typeof generatedColumnNegatives).toBe("function");
        expect(typeof generatedColumnPositives).toBe("function");
    });
});
