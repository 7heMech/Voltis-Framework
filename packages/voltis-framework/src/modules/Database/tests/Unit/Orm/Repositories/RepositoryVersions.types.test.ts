import { describe, expect, test } from "bun:test";

import { AggregateRepository, idPrimaryKey, integer, table, TableRepository, text } from "#voltis/modules/Database/main";
import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { Identity } from "#voltis/modules/Domain/Identity";
import type { MutableRow, StaleEntityReason, TableReference } from "#voltis/modules/Database/main";
import type { InferInsert } from "#voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "#voltis/modules/Database/Schema/Types/InferRow";

/**
 * How `versionOf()` and `expectVersion()` are typed, on both tiers: the
 * version comes out as its decimal digits, a string, the form a caller
 * carries it in; and goes back in as a number, a bigint or its digits,
 * the forms a caller has it in. Anything else is a compile error, and
 * refused at runtime too, since the value comes from outside the
 * process. `StaleEntityReason` names both ways an object is found stale.
 * Both calls compile only over a table declared with the `versionColumn`
 * option; one whose type lost its mark — annotated by hand — still
 * compiles, and is refused at runtime.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const articles = table("articles", { id: idPrimaryKey(), title: text(), version: integer().default(1) }, { versionColumn: true });

class ArticleRepository extends TableRepository<typeof articles>
{
    protected readonly table = articles;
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

    protected toDomain(row: InferRow<typeof articles>): Article
    {
        return Article.reconstitute(row.id);
    }

    protected toRow(_article: Article): InferInsert<typeof articles>
    {
        return { title: "T" };
    }
}

const notes = table("notes", { id: idPrimaryKey(), body: text() });
const annotatedNotes: TableReference<"notes", (typeof notes)["$definitions"]> = notes;

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class AnnotatedNoteRepository extends TableRepository<typeof annotatedNotes>
{
    protected readonly table = annotatedNotes;
}

class Note extends AggregateRoot<number>
{
    public static reconstitute(id: number): Note
    {
        return new Note(Identity.of(id));
    }
}

class NoteAggregateRepository extends AggregateRepository<typeof notes, Note>
{
    protected readonly table = notes;

    protected toDomain(row: InferRow<typeof notes>): Note
    {
        return Note.reconstitute(row.id);
    }

    protected toRow(_note: Note): InferInsert<typeof notes>
    {
        return { body: "B" };
    }
}

declare const articleRepository: ArticleRepository;
declare const articleAggregates: ArticleAggregateRepository;
declare const article: MutableRow<typeof articles>;
declare const articleAggregate: Article;
declare const noteRepository: NoteRepository;
declare const annotatedNoteRepository: AnnotatedNoteRepository;
declare const noteAggregates: NoteAggregateRepository;
declare const note: MutableRow<typeof notes>;
declare const annotatedNote: MutableRow<typeof annotatedNotes>;
declare const noteAggregate: Note;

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

function gatedToVersionedTables(): void
{
    // A table whose type lost its mark compiles; the call is refused at runtime.
    void annotatedNoteRepository.versionOf(annotatedNote);
    annotatedNoteRepository.expectVersion(annotatedNote, 1);

    // @ts-expect-error — versionOf() over a table declared without the versionColumn option
    void noteRepository.versionOf(note);
    // @ts-expect-error — and expectVersion()
    noteRepository.expectVersion(note, 1);
    // @ts-expect-error — on the aggregate tier as on the table tier
    void noteAggregates.versionOf(noteAggregate);
    // @ts-expect-error — and its expectVersion()
    noteAggregates.expectVersion(noteAggregate, 1);
}

describe("the repositories' version typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([typeof versionShapes, typeof refusedVersions, typeof gatedToVersionedTables]).toEqual(["function", "function", "function"]);
    });
});
