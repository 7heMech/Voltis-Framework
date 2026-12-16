import { describe, expect, test } from "bun:test";

import type { Context } from "#voltis/modules/Http/Context";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { archive } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies, withEncryption } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { RecordingQueryTarget, walkingArchiveTarget } from "#voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createJsonRequestContext, createRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { makePaginationSettings } from "#voltis/modules/Testing/Internal/Pagination/PaginationTestServices";

/**
 * The request forms through the real `HttpKernel`: route resolution →
 * a handler calling `paginate(context.request)` — or the numbered twin —
 * → the negotiated response from the exception pipeline. What is
 * pinned here is the wiring that ties the request forms to what a
 * client receives, over a recording target so no database is needed:
 *
 *   - A refused cursor renders as the framework's negotiated 400 with
 *     the code `invalid_cursor` and the fixed, status-prefixed
 *     message — never as an unhandled 500 — and the body names no
 *     check, so a client probing cursors learns nothing.
 *   - A genuine cursor sent in the wrong direction renders as the same
 *     400 with the message naming the request's own parameters.
 *   - A bad size, or both cursors, renders as the ordinary 422
 *     `validation_failed` with `errors` keyed by the parameter.
 *   - The body's shape is the client's to negotiate: JSON under
 *     `Accept: application/json`, the HTML error page for an
 *     indifferent client.
 *   - A refused request executes no statement.
 *
 * The translation itself is pinned in `QueryBuilderRequestPagination`;
 * the negotiation rules in the Http module's own suites. This file
 * asserts only that the two meet in the kernel.
 */

type DispatchResult = {
    readonly response: Response;
    readonly target: RecordingQueryTarget;
};

type ErrorBody = {
    readonly code: string;
    readonly message: string;
    readonly errors?: Record<string, string[]>;
};

/** The envelope the keyset route writes, as the client parses it. */
type PageBody = {
    readonly data: readonly { readonly id: number }[];
    readonly meta: { readonly hasNext: boolean; readonly hasPrevious: boolean };
    readonly links: { readonly next: string | null; readonly previous: string | null };
};

/**
 * One kernel shape for the suite: the keyset route and the numbered
 * route, each over a fresh walking archive target so a case can assert
 * what ran. The context's own path picks the route.
 */
async function dispatch(context: Context): Promise<DispatchResult>
{
    const target = walkingArchiveTarget({ total: 6 });
    const builders = new QueryBuilderFactory(
        buildQueryBuilderDependencies(target, {
            container: withEncryption(createTestServiceContainer()),
            paginationSettings: makePaginationSettings(),
        })
    );
    const router = new Router();

    router.get("/archive", async (handlerContext) => {
        const page = await builders.from(archive).orderBy(archive.id.asc()).paginate(handlerContext.request, { defaultSize: 2 });

        return handlerContext.response.json(page);
    });

    router.get("/archive/numbered", async (handlerContext) => {
        const page = await builders.from(archive).orderBy(archive.id.asc())
            .paginateByOffset(handlerContext.request, { defaultSize: 2, withTotal: true });

        return handlerContext.response.json(page);
    });

    router.compile(createTestServiceContainer());

    const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null);

    return { response: await kernel.handle(context), target };
}

/** The path and query of an absolute link the page wrote, for the next hop through the kernel. */
function pathOf(link: string | null): string
{
    if (link === null)
    {
        throw new Error("expected a link, but the page carried none");
    }

    const url = new URL(link);

    return `${url.pathname}${url.search}`;
}

/** The first page's next cursor, minted by the same builders the later hop will decode it with. */
async function firstPageLinks(): Promise<PageBody["links"]>
{
    const { response } = await dispatch(createJsonRequestContext("/archive"));
    const body = await response.json() as PageBody;

    return body.links;
}

describe("the request forms through the kernel", () => {
    describe("the sanity check — a page a client can follow", () => {
        test("GET /archive writes { data, meta, links } with an absolute next link, and following it reaches the next page", async () => {
            const { response } = await dispatch(createJsonRequestContext("/archive"));

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");

            const firstPage = await response.json() as PageBody;

            expect(firstPage.data.map((row) => row.id)).toEqual([1, 2]);
            expect(firstPage.meta.hasNext).toBe(true);
            expect(firstPage.links.previous).toBeNull();
            // The request named no size, so the link names none — the per-call default applies again on the next hop.
            expect(firstPage.links.next).toStartWith("https://voltis.test/archive?after=");

            const { response: nextResponse } = await dispatch(createJsonRequestContext(pathOf(firstPage.links.next)));
            const secondPage = await nextResponse.json() as PageBody;

            expect(secondPage.data.map((row) => row.id)).toEqual([3, 4]);
            expect(secondPage.meta.hasPrevious).toBe(true);
        });
    });

    describe("a refused cursor is the negotiated 400", () => {
        test("?after=garbage under Accept: application/json → 400 JSON with the code invalid_cursor and the fixed, status-prefixed message — and no statement ran", async () => {
            const { response, target } = await dispatch(createJsonRequestContext("/archive?after=garbage"));

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");

            const body = await response.json() as ErrorBody;

            expect(body).toEqual({
                code: "invalid_cursor",
                message: "400 The pagination cursor is invalid. Request the first page again.",
            });
            expect(JSON.stringify(body)).not.toMatch(/decrypt|signature|fingerprint|cause/iu);
            expect(target.executedStatements).toHaveLength(0);
        });

        test("the same request from an indifferent client (no Accept) → 400 as the HTML error page", async () => {
            const { response } = await dispatch(createRequestContext("/archive?after=garbage"));

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");

            const html = await response.text();

            expect(html).toContain("400");
            expect(html).not.toMatch(/decrypt|signature|fingerprint/iu);
        });

        test("a next cursor sent as ?before= → 400 whose message names the request's parameters", async () => {
            const links = await firstPageLinks();
            const nextCursor = new URL(links.next as string).searchParams.get("after") as string;

            const { response } = await dispatch(createJsonRequestContext(`/archive?size=2&before=${encodeURIComponent(nextCursor)}`));

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(await response.json()).toEqual({
                code: "invalid_cursor",
                message: "400 The cursor in 'before' was issued as a next cursor: send it as 'after'.",
            });
        });

        test("the mirror — a previous cursor sent as ?after= → 400 naming the previous cursor and the after parameter", async () => {
            const links = await firstPageLinks();
            const { response: secondResponse } = await dispatch(createJsonRequestContext(pathOf(links.next)));
            const secondPage = await secondResponse.json() as PageBody;
            const previousCursor = new URL(secondPage.links.previous as string).searchParams.get("before") as string;

            const { response } = await dispatch(createJsonRequestContext(`/archive?size=2&after=${encodeURIComponent(previousCursor)}`));

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(await response.json()).toEqual({
                code: "invalid_cursor",
                message: "400 The cursor in 'after' was issued as a previous cursor: send it as 'before'.",
            });
        });
    });

    describe("a bad request is the ordinary 422", () => {
        test("?size=abc → 422 validation_failed with errors.size, and no statement ran", async () => {
            const { response, target } = await dispatch(createJsonRequestContext("/archive?size=abc"));

            expect(response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);

            const body = await response.json() as ErrorBody;

            expect(body.code).toBe("validation_failed");
            expect(body.message).toStartWith("422 ");
            expect(body.errors?.["size"]).toContain("The size field must be a number.");
            expect(target.executedStatements).toHaveLength(0);
        });

        test("?after=A&before=B → 422 keyed on before, and no statement ran", async () => {
            const { response, target } = await dispatch(createJsonRequestContext("/archive?after=A&before=B"));

            expect(response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);

            const body = await response.json() as ErrorBody;

            expect(Object.keys(body.errors ?? {})).toEqual(["before"]);
            expect(target.executedStatements).toHaveLength(0);
        });

        test("?page=0 on the numbered route → 422 keyed on page, and no statement ran", async () => {
            const { response, target } = await dispatch(createJsonRequestContext("/archive/numbered?page=0"));

            expect(response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);

            const body = await response.json() as ErrorBody;

            expect(body.errors?.["page"]).toContain("Must be between 1 and 4503599627370495.");
            expect(target.executedStatements).toHaveLength(0);
        });
    });

    describe("the numbered route", () => {
        test("?page=2 writes the numbered envelope with its total and the four links, from the request's own origin", async () => {
            const { response } = await dispatch(createJsonRequestContext("/archive/numbered?page=2"));

            expect(response.status).toBe(HttpStatus.OK);
            expect(await response.json()).toEqual({
                data: [
                    { id: 3, email: "user-3", plan: "free", createdAt: null, teamId: null },
                    { id: 4, email: "user-4", plan: "free", createdAt: null, teamId: null },
                ],
                meta: { page: 2, size: 2, count: 2, total: 6, lastPage: 3, from: 3, to: 4, hasNext: true, hasPrevious: true },
                links: {
                    first: "https://voltis.test/archive/numbered?page=1",
                    previous: "https://voltis.test/archive/numbered?page=1",
                    next: "https://voltis.test/archive/numbered?page=3",
                    last: "https://voltis.test/archive/numbered?page=3",
                },
            });
        });
    });
});
