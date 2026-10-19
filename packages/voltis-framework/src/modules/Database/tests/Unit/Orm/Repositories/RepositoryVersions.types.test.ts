import { describe, expect, test } from "bun:test";

import { AggregateRepository, idPrimaryKey, integer, table, TableRepository, text } from "@voltis/modules/Database/main";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Identity } from "@voltis/modules/Domain/Identity";
import type { MutableRow, StaleEntityReason } from "@voltis/modules/Database/main";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";

/**
 * How `versionOf()` and `expectVersion()` are typed, on both tiers: the
 * version comes out as its decimal digits, a string, the form a caller
 * carries it in; and goes back in as a number, a bigint or its digits,
 * the forms a caller has it in. Anything else is a compile error, and
 * refused at runtime too, since the value comes from outside the
 * process. `StaleEntityReason` names both ways an object is found stale.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const articles = table("articles", { id: idPrimaryKey(), title: text(), version: integer().default(1) });

class ArticleRepository extends TableRepository<typeof articles>
{
    protected readonly table = articles;
    protected override readonly versionColumn = articles.version;
}

class Article extends AggregateRoot<number>
{
    public static reconstitute(id: number): Article
    {
        return new Article(Identity.of(id));
    }
}

class ArticleAggregateRepository extends AggregateRepository<typeof articles, Article>
{
    protected readonly table = articles;
    protected override readonly versionColumn = articles.version;

    protected toDomain(row: InferRow<typeof articles>): Article
    {
        return Article.reconstitute(row.id);
    }

    protected toRow(_article: Article): InferInsert<typeof articles>
    {
        return { title: "T" };
    }
}

declare const articleRepository: ArticleRepository;
declare const articleAggregates: ArticleAggregateRepository;
declare const article: MutableRow<typeof articles>;
declare const articleAggregate: Article;

function versionShapes(): void
{
    const rowVersion = articleRepository.versionOf(article);
    const aggregateVersion = articleAggregates.versionOf(articleAggregate);

    articleRepository.expectVersion(article, 4);
    articleRepository.expectVersion(article, 4n);
    articleRepository.expectVersion(article, "4");
    articleAggregates.expectVersion(articleAggregate, rowVersion);

    type _Shapes = [
        Expect<Equal<typeof rowVersion, string>>,
        Expect<Equal<typeof aggregateVersion, string>>,
        Expect<Equal<ReturnType<typeof articleRepository.expectVersion>, void>>,
        Expect<Equal<StaleEntityReason, "update-affected-no-row" | "expected-version-mismatch">>,
    ];

    const shapesHold: _Shapes = [true, true, true, true];

    void shapesHold;
}

function refusedVersions(): void
{
    // @ts-expect-error — a version is a number, a bigint or its digits, never a boolean
    articleRepository.expectVersion(article, true);
    // @ts-expect-error — nor an object holding one
    articleRepository.expectVersion(article, { version: 4 });
    // @ts-expect-error — nor nothing: an absent version is the caller's to handle before the call
    articleRepository.expectVersion(article, undefined);
    // @ts-expect-error — nor null
    articleAggregates.expectVersion(articleAggregate, null);
    // @ts-expect-error — the aggregate tier reads its own roots, not rows
    articleAggregates.versionOf(article);
}

describe("the repositories' version typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([typeof versionShapes, typeof refusedVersions]).toEqual(["function", "function"]);
    });
});
