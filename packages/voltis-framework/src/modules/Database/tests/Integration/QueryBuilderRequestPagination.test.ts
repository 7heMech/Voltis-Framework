import { describe, expect, test } from "bun:test";

import { CursorDirectionError } from "#voltis/modules/Database/Errors/CursorDirectionError";
import { InvalidCursorError } from "#voltis/modules/Database/Errors/InvalidCursorError";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import type { HttpRequest } from "#voltis/modules/Http/HttpRequest";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { CursorProtection } from "#voltis/modules/Pagination/Enums/CursorProtection";
import { PaginationOptionError } from "#voltis/modules/Pagination/Errors/PaginationOptionError";
import { InvalidCursorException } from "#voltis/modules/Pagination/Exceptions/InvalidCursorException";
import { LinkedOffsetPage } from "#voltis/modules/Pagination/LinkedOffsetPage";
import { LinkedPage } from "#voltis/modules/Pagination/LinkedPage";
import type { PaginationSettingsFields } from "#voltis/modules/Pagination/PaginationSettings";
import type { Cursor } from "#voltis/modules/Pagination/Types/Cursor";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { archive } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies, withEncryption } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { RecordingQueryTarget, idsOf, walkingArchiveTarget } from "#voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { testContext, testRequest, testRequestBehindTrustedProxy } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { makePaginationSettings } from "#voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";

/**
 * The builder's request forms — `paginate(request, …)` and
 * `paginateByOffset(request, …)` — over a recording target: what the
 * request decides, what is refused before any statement runs, how a
 * refused cursor reaches the client, what passes through to the walk,
 * and the links the pages carry. The reader, the link builders and the
 * page classes are each pinned in their own suites; this file pins the
 * seam that joins them to the query.
 */

const REQUEST_ORIGIN = "https://voltis.test/archive";

function buildersOver(target: RecordingQueryTarget, settings: Partial<PaginationSettingsFields> = {}): QueryBuilderFactory
{
    return new QueryBuilderFactory(
        buildQueryBuilderDependencies(target, {
            container: withEncryption(createTestServiceContainer()),
            paginationSettings: makePaginationSettings(settings),
        })
    );
}

function requestFor(query: string = ""): HttpRequest
{
    return testRequest(new Request(`${REQUEST_ORIGIN}${query}`));
}

/** The last numeric bind of the first statement the target ran — the over-fetch limit of a page statement. */
function limitBindOf(target: RecordingQueryTarget): unknown
{
    return target.executedStatements[0]?.statement.parameters.at(-1);
}

function cursorFrom(link: string | null, parameter: string = "after"): string
{
    if (link === null)
    {
        throw new Error("expected a link, but the page carried none");
    }

    const token = new URL(link).searchParams.get(parameter);

    if (token === null)
    {
        throw new Error(`expected the link to carry '${parameter}'`);
    }

    return token;
}

async function captureRejection(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the walk to be refused, but it ran");
}

describe("paginate(request) and paginateByOffset(request) — the builder's request forms", () => {
    describe("what the request decides", () => {
        test("no query: the settings' default size is the page size, and the over-fetch limit bind is one more", async () => {
            const target = walkingArchiveTarget();
            const page = await buildersOver(target).from(archive).orderBy(archive.id.asc()).paginate(requestFor());

            expect(page).toBeInstanceOf(LinkedPage);
            expect(page.size).toBe(20);
            expect(limitBindOf(target)).toBe(21);
            expect(idsOf(page.items)).toEqual([1, 2, 3, 4, 5, 6]);
            expect(page.hasNext).toBe(false);
        });

        test("{ defaultSize: 3 } is the page size when the request names none — limit bind 4", async () => {
            const target = walkingArchiveTarget();
            const page = await buildersOver(target).from(archive).orderBy(archive.id.asc()).paginate(requestFor(), { defaultSize: 3 });

            expect(page.size).toBe(3);
            expect(limitBindOf(target)).toBe(4);
            expect(idsOf(page.items)).toEqual([1, 2, 3]);
            expect(page.hasNext).toBe(true);
        });

        test("?size=2 beats { defaultSize: 3 } — the per-call value is a default, never a fixed page size", async () => {
            const target = walkingArchiveTarget();
            const page = await buildersOver(target).from(archive).orderBy(archive.id.asc()).paginate(requestFor("?size=2"), { defaultSize: 3 });

            expect(page.size).toBe(2);
            expect(limitBindOf(target)).toBe(3);
            expect(idsOf(page.items)).toEqual([1, 2]);
        });

        test("?after= walks on from the cursor the previous page minted", async () => {
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor("?size=2"));
            const second = await builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor(`?size=2&after=${first.nextCursor}`));

            expect(idsOf(second.items)).toEqual([3, 4]);
            expect(second.hasPrevious).toBe(true);
            expect(second.hasNext).toBe(true);
        });

        test("the offset form with no query: page 1 of the default size and no total", async () => {
            const target = walkingArchiveTarget();
            const page = await buildersOver(target).from(archive).orderBy(archive.id.asc()).paginateByOffset(requestFor());

            expect(page).toBeInstanceOf(LinkedOffsetPage);
            expect(page.page).toBe(1);
            expect(page.size).toBe(20);
            expect(page.total).toBeNull();
            expect(page.links.last).toBeNull();
            expect(idsOf(page.items)).toEqual([1, 2, 3, 4, 5, 6]);
        });

        test("?page=2&size=2 with { withTotal: true }: the window, the total and the facts derived from it", async () => {
            const target = walkingArchiveTarget({ total: 6 });
            const page = await buildersOver(target).from(archive).orderBy(archive.id.asc())
                .paginateByOffset(requestFor("?page=2&size=2"), { withTotal: true });

            expect(idsOf(page.items)).toEqual([3, 4]);
            expect(page.total).toBe(6);
            expect(page.lastPage).toBe(3);
            expect(page.from).toBe(3);
            expect(page.to).toBe(4);
            expect(page.hasNext).toBe(true);
            expect(page.hasPrevious).toBe(true);
        });
    });

    describe("what is refused before any statement runs", () => {
        test("{ defaultSize: 2, maxSize: 5 } and ?size=6 → 422 keyed on size, with no statement executed", async () => {
            const target = walkingArchiveTarget();
            const failure = await captureRejection(() =>
                buildersOver(target).from(archive).orderBy(archive.id.asc()).paginate(requestFor("?size=6"), { defaultSize: 2, maxSize: 5 })
            );

            expect(failure).toBeInstanceOf(ValidationException);
            expect((failure as ValidationException).errors["size"]).toContain("Must be between 1 and 5.");
            expect(target.executedStatements).toHaveLength(0);
        });

        test("{ defaultSize: 200 } is refused at the call as PaginationOptionError — a developer's option, never a 422 — with no statement executed", async () => {
            const target = walkingArchiveTarget();
            const failure = await captureRejection(() =>
                buildersOver(target).from(archive).orderBy(archive.id.asc()).paginate(requestFor(), { defaultSize: 200 })
            );

            expect(failure).toBeInstanceOf(PaginationOptionError);
            expect((failure as PaginationOptionError).optionName).toBe("defaultSize");
            expect(target.executedStatements).toHaveLength(0);
        });

        test("?size=abc → 422 with the rule message, no statement", async () => {
            const target = walkingArchiveTarget();
            const failure = await captureRejection(() =>
                buildersOver(target).from(archive).orderBy(archive.id.asc()).paginate(requestFor("?size=abc"))
            );

            expect((failure as ValidationException).errors["size"]).toContain("The size field must be a number.");
            expect(target.executedStatements).toHaveLength(0);
        });

        test("?after=A&before=B → 422 keyed on before, no statement", async () => {
            const target = walkingArchiveTarget();
            const failure = await captureRejection(() =>
                buildersOver(target).from(archive).orderBy(archive.id.asc()).paginate(requestFor("?after=A&before=B"))
            );

            expect(failure).toBeInstanceOf(ValidationException);
            expect(Object.keys((failure as ValidationException).errors)).toEqual(["before"]);
            expect(target.executedStatements).toHaveLength(0);
        });

        test("?page=0 on the offset form → 422 keyed on page, no statement", async () => {
            const target = walkingArchiveTarget();
            const failure = await captureRejection(() =>
                buildersOver(target).from(archive).orderBy(archive.id.asc()).paginateByOffset(requestFor("?page=0"))
            );

            expect(failure).toBeInstanceOf(ValidationException);
            // The ceiling at the default size of 20: floor(MAX_SAFE_INTEGER / 20).
            expect((failure as ValidationException).errors["page"]).toContain("Must be between 1 and 450359962737049.");
            expect(target.executedStatements).toHaveLength(0);
        });
    });

    describe("renamed parameters are read and written by their names", () => {
        test("{ parameters: { size: 'pageSize', after: 'cursor', before: 'backCursor' } }: ?pageSize=2 is read, and the next link is written as cursor=", async () => {
            const target = walkingArchiveTarget();
            const page = await buildersOver(target).from(archive).orderBy(archive.id.asc()).paginate(
                requestFor("?pageSize=2&size=9"),
                { parameters: { size: "pageSize", after: "cursor", before: "backCursor" } }
            );

            expect(page.size).toBe(2);
            expect(page.links.next).toBe(`${REQUEST_ORIGIN}?pageSize=2&size=9&cursor=${page.nextCursor}`);
        });
    });

    describe("a refused cursor reaches the client as InvalidCursorException", () => {
        test("?after=garbage → a 400 with the code invalid_cursor, whose cause is the codec's InvalidCursorError — and no statement ran", async () => {
            const target = walkingArchiveTarget();
            const failure = await captureRejection(() =>
                buildersOver(target).from(archive).orderBy(archive.id.asc()).paginate(requestFor("?after=garbage"))
            );

            expect(failure).toBeInstanceOf(InvalidCursorException);
            expect((failure as InvalidCursorException).statusCode).toBe(HttpStatus.BAD_REQUEST);
            expect((failure as InvalidCursorException).code).toBe("invalid_cursor");
            expect((failure as InvalidCursorException).message).toBe("The pagination cursor is invalid. Request the first page again.");
            expect((failure as InvalidCursorException).cause).toBeInstanceOf(InvalidCursorError);
            expect(target.executedStatements).toHaveLength(0);
        });

        test("a tampered protected cursor translates the same way", async () => {
            const target = walkingArchiveTarget();
            const builders = buildersOver(target, { cursor: CursorProtection.Encrypted });
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor("?size=2"));
            const token = cursorFrom(first.links.next);
            const tampered = `${token.slice(0, -2)}${token.slice(-2) === "AA" ? "BB" : "AA"}`;

            const failure = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor(`?size=2&after=${encodeURIComponent(tampered)}`))
            );

            expect(failure).toBeInstanceOf(InvalidCursorException);
            expect((failure as InvalidCursorException).cause).toBeInstanceOf(InvalidCursorError);
        });

        test("a cursor minted under one scope is refused under another", async () => {
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor("?size=2"), { scope: "tenant-a" });

            const failure = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor(`?size=2&after=${first.nextCursor}`), { scope: "tenant-b" })
            );

            expect(failure).toBeInstanceOf(InvalidCursorException);
        });

        test("a next cursor sent as ?before= → the same class, naming the request's parameters, with CursorDirectionError as its cause", async () => {
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor("?size=2"));

            const failure = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor(`?size=2&before=${first.nextCursor}`))
            );

            expect(failure).toBeInstanceOf(InvalidCursorException);
            expect((failure as InvalidCursorException).message).toBe("The cursor in 'before' was issued as a next cursor: send it as 'after'.");
            expect((failure as InvalidCursorException).cause).toBeInstanceOf(CursorDirectionError);
        });

        test("the mirror — a previous cursor sent as ?after= → 400 naming the previous cursor and the after parameter", async () => {
            // Both labels in the message come from the direction the
            // codec found in the token; this pins the `mintedAs === "before"`
            // branch, which the next-as-before case above never renders.
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor("?size=2"));
            const second = await builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor(`?size=2&after=${first.nextCursor}`));

            const failure = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor(`?size=2&after=${second.previousCursor}`))
            );

            expect(failure).toBeInstanceOf(InvalidCursorException);
            expect((failure as InvalidCursorException).message).toBe("The cursor in 'after' was issued as a previous cursor: send it as 'before'.");
            expect((failure as InvalidCursorException).cause).toBeInstanceOf(CursorDirectionError);
            expect(((failure as InvalidCursorException).cause as CursorDirectionError).givenAs).toBe("after");
            expect(((failure as InvalidCursorException).cause as CursorDirectionError).mintedAs).toBe("before");
        });

        test("under renamed parameters the direction message names the request's own names", async () => {
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);
            const parameters = { after: "cursorAfter", before: "cursorBefore" };
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor("?size=2"), { parameters });

            const failure = await captureRejection(() =>
                builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor(`?size=2&cursorBefore=${first.nextCursor}`), { parameters })
            );

            expect((failure as InvalidCursorException).message).toBe(
                "The cursor in 'cursorBefore' was issued as a next cursor: send it as 'cursorAfter'."
            );
        });

        test("the options form keeps throwing the walk's own errors — the translation belongs to the request form alone", async () => {
            const target = walkingArchiveTarget();
            const builders = buildersOver(target);
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2 });

            expect(await captureRejection(() => builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, after: "garbage" as Cursor })))
                .toBeInstanceOf(InvalidCursorError);
            expect(await captureRejection(() => builders.from(archive).orderBy(archive.id.asc()).paginate({ size: 2, before: first.nextCursor as Cursor })))
                .toBeInstanceOf(CursorDirectionError);
        });
    });

    describe("the walk's own options pass through", () => {
        test("{ cursor: Plain } under encrypted settings mints a cursor that is base64url of its own JSON", async () => {
            const target = walkingArchiveTarget();
            const page = await buildersOver(target, { cursor: CursorProtection.Encrypted }).from(archive).orderBy(archive.id.asc())
                .paginate(requestFor("?size=2"), { cursor: CursorProtection.Plain });

            expect(Buffer.from(page.nextCursor as string, "base64url").toString("utf8")).toContain("\"fingerprint\"");
        });

        test("{ cursor: 'sealed' } is refused by the walk as it always is — a QueryBuildError, never translated to a 400", async () => {
            const target = walkingArchiveTarget();
            const failure = await captureRejection(() =>
                buildersOver(target).from(archive).orderBy(archive.id.asc()).paginate(requestFor(), { cursor: "sealed" as never })
            );

            expect(failure).toBeInstanceOf(QueryBuildError);
            expect(failure).not.toBeInstanceOf(InvalidCursorException);
        });
    });

    describe("the links a page carries", () => {
        test("the first page links next and not previous; the link carries the request's size and the page's own next cursor", async () => {
            const page = await buildersOver(walkingArchiveTarget()).from(archive).orderBy(archive.id.asc()).paginate(requestFor("?size=2"));

            expect(page.links.next).toBe(`${REQUEST_ORIGIN}?size=2&after=${page.nextCursor}`);
            expect(page.links.previous).toBeNull();
        });

        test("following links.next and then its links.previous walks there and back", async () => {
            const builders = buildersOver(walkingArchiveTarget());
            const first = await builders.from(archive).orderBy(archive.id.asc()).paginate(requestFor("?size=2"));
            const second = await builders.from(archive).orderBy(archive.id.asc()).paginate(testRequest(new Request(first.links.next as string)));
            const back = await builders.from(archive).orderBy(archive.id.asc()).paginate(testRequest(new Request(second.links.previous as string)));

            expect(idsOf(second.items)).toEqual([3, 4]);
            expect(second.links.previous).toBe(`${REQUEST_ORIGIN}?size=2&before=${second.previousCursor}`);
            expect(idsOf(back.items)).toEqual([1, 2]);
        });

        test("the forwarded origin and prefix of the request reach the links", async () => {
            const request = testRequestBehindTrustedProxy(new Request("http://10.0.0.7/archive?size=2", {
                headers: { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "api.example.com", "X-Forwarded-Prefix": "/v1" },
            }));
            const page = await buildersOver(walkingArchiveTarget()).from(archive).orderBy(archive.id.asc()).paginate(request);

            expect(page.links.next).toBe(`https://api.example.com/v1/archive?size=2&after=${page.nextCursor}`);
        });

        test("links.query, links.fragment and links.path reach the links", async () => {
            const page = await buildersOver(walkingArchiveTarget()).from(archive).orderBy(archive.id.asc()).paginate(
                requestFor("?size=2"),
                { links: { query: { view: "compact" }, fragment: "results", path: "/v2/archive" } }
            );

            expect(page.links.next).toBe(`https://voltis.test/v2/archive?size=2&view=compact&after=${page.nextCursor}#results`);
        });

        test("the offset form links first, previous, next and last from the request, and url(n) names any page", async () => {
            const page = await buildersOver(walkingArchiveTarget({ total: 6 })).from(archive).orderBy(archive.id.asc())
                .paginateByOffset(requestFor("?page=2&size=2"), { withTotal: true });

            expect(page.links).toEqual({
                first: `${REQUEST_ORIGIN}?size=2&page=1`,
                previous: `${REQUEST_ORIGIN}?size=2&page=1`,
                next: `${REQUEST_ORIGIN}?size=2&page=3`,
                last: `${REQUEST_ORIGIN}?size=2&page=3`,
            });
            expect(page.url(9)).toBe(`${REQUEST_ORIGIN}?size=2&page=9`);
        });

        test("the offset form's urlRange() is bounded by the settings' maxLinkWindow, and the call's own maxLinkWindow — a number or null — replaces it", async () => {
            const builders = buildersOver(walkingArchiveTarget({ total: 6 }), { maxLinkWindow: 2 });
            const bounded = await builders.from(archive).orderBy(archive.id.asc()).paginateByOffset(requestFor("?size=2"), { withTotal: true });
            const widened = await builders.from(archive).orderBy(archive.id.asc()).paginateByOffset(requestFor("?size=2"), { maxLinkWindow: 3 });
            const unbounded = await builders.from(archive).orderBy(archive.id.asc()).paginateByOffset(requestFor("?size=2"), { maxLinkWindow: null });

            expect(bounded.urlRange(1, 2)).toHaveLength(2);
            expect(() => bounded.urlRange(1, bounded.lastPage as number)).toThrow(PaginationOptionError);
            expect(() => bounded.urlRange(1, 3)).toThrow("a window from 1 to 3 spans 3 pages, past the 2 that maxLinkWindow allows");
            expect(widened.urlRange(1, 3)).toHaveLength(3);
            expect(unbounded.urlRange(1, 500)).toHaveLength(500);
        });
    });

    describe("the envelope a response writes", () => {
        test("context.response.json(page) emits { data, meta, links } for the keyset form", async () => {
            const page = await buildersOver(walkingArchiveTarget()).from(archive).orderBy(archive.id.asc()).paginate(requestFor("?size=2"));
            const context = testContext(new Request(REQUEST_ORIGIN));
            const body = context.response.json(page).body;

            expect(typeof body).toBe("string");
            expect(JSON.parse(body as string)).toEqual({
                data: page.items,
                meta: { size: 2, count: 2, hasNext: true, hasPrevious: false, nextCursor: page.nextCursor, previousCursor: null },
                links: { next: page.links.next, previous: null },
            });
        });

        test("… and { data, meta, links } with the nine facts and four links for the offset form", async () => {
            const page = await buildersOver(walkingArchiveTarget({ total: 6 })).from(archive).orderBy(archive.id.asc())
                .paginateByOffset(requestFor("?page=2&size=2"), { withTotal: true });
            const context = testContext(new Request(REQUEST_ORIGIN));
            const body = context.response.json(page).body;

            expect(JSON.parse(body as string)).toEqual({
                data: page.items,
                meta: { page: 2, size: 2, count: 2, total: 6, lastPage: 3, from: 3, to: 4, hasNext: true, hasPrevious: true },
                links: page.links,
            });
        });
    });
});
