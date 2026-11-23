import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { PublicFileIndex } from "@voltis/modules/Http/PublicFiles/PublicFileIndex";
import { PublicFolderBuilder } from "@voltis/modules/Testing/Internal/FileSystem/PublicFolderBuilder";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * Through the kernel, the fallback route runs as a matched route does,
 * with its group's middleware, and its response varies on `Accept`, as
 * does the `404` the same path gives a JSON client, since the two differ
 * only by what the client asked for. A request the fallback answers has
 * found no route of its own path, so in development the public folder
 * is walked again for it, and a file added since is served.
 */

const PAGE_ACCEPT = "text/html,application/xhtml+xml";

/** Marks the response, so a case can tell the group's middleware ran. */
class GroupMarkingMiddleware extends Middleware
{
    public static readonly displayName: string = "GroupMarkingMiddleware";

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        context.response.setHeader("X-Group-Middleware", "ran");

        return await next();
    }
}

/** Answers before the handler is reached, as a login redirect would. */
class AnsweringMiddleware extends Middleware
{
    public static readonly displayName: string = "AnsweringMiddleware";

    public async handle(context: Context, _next: MiddlewareNext): Promise<HttpResponse>
    {
        return context.response.text("answered by the middleware", 401);
    }
}

function shell(context: RouteContext<Record<string, never>>): HttpResponse
{
    return context.response.html("<div id=\"app\"></div>");
}

function varyOf(response: Response): readonly string[]
{
    return (response.headers.get("Vary") ?? "").split(",").map((name) => name.trim()).filter((name) => name !== "");
}

describe("the fallback route through the kernel", () =>
{
    SessionTestWiring.installIsolation();

    test("its response varies on Accept, as does the 404 the same path gives a JSON client, and an ordinary route's does not", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.plainRoute("GET", "/home", (context) => context.response.text("home"));
        harness.router.fallback(shell);

        const page = await harness.send("/about", { headers: { Accept: PAGE_ACCEPT } });
        const json = await harness.send("/about", { headers: { Accept: "application/json" } });
        const ordinary = await harness.send("/home", { headers: { Accept: PAGE_ACCEPT } });

        expect([page.response.status, await page.response.text()]).toEqual([200, "<div id=\"app\"></div>"]);
        expect(varyOf(page.response)).toContain("Accept");
        expect(json.response.status).toBe(404);
        expect(varyOf(json.response)).toContain("Accept");
        expect(varyOf(ordinary.response)).not.toContain("Accept");
    });

    test("runs its group's middleware, and a middleware that answers first still has its response vary on Accept", async () =>
    {
        const marked = SessionKernelHarness.create();
        const answered = SessionKernelHarness.create();

        marked.router.group({ middleware: [GroupMarkingMiddleware] }, (group) => group.fallback(shell));
        answered.router.group({ middleware: [AnsweringMiddleware] }, (group) => group.fallback(shell));

        const markedPage = await marked.send("/about", { headers: { Accept: PAGE_ACCEPT } });
        const answeredPage = await answered.send("/about", { headers: { Accept: PAGE_ACCEPT } });

        expect(markedPage.response.headers.get("X-Group-Middleware")).toBe("ran");
        expect([answeredPage.response.status, await answeredPage.response.text()]).toEqual([401, "answered by the middleware"]);
        expect(varyOf(answeredPage.response)).toContain("Accept");
    });

    test("a fallback registered on the router runs no group's middleware", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.router.group({ middleware: [GroupMarkingMiddleware] }, (group) => group.get("/grouped", (context) => context.response.text("grouped")));
        harness.router.fallback(shell);

        const page = await harness.send("/about", { headers: { Accept: PAGE_ACCEPT } });

        expect(page.response.headers.get("X-Group-Middleware")).toBeNull();
    });

    describe("and the public folder", () =>
    {
        let nowMs = 0;
        let nowSpy: ReturnType<typeof spyOn> | null = null;

        beforeEach(() =>
        {
            ensureTestLoggerBootstrapped();
            nowMs = 50_000;
            nowSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
        });

        afterEach(() =>
        {
            nowSpy?.mockRestore();
            PublicFolderBuilder.removeAll();
        });

        function harnessOver(folder: PublicFolderBuilder, refreshesOnMiss: boolean): SessionKernelHarness
        {
            const index = new PublicFileIndex({ publicFolderPath: folder.publicFolder, refreshesOnMiss: refreshesOnMiss });

            index.build();

            const harness = SessionKernelHarness.create({ publicFileIndex: index });

            harness.router.fallback(shell);

            return harness;
        }

        test("in development, a fallback match walks the folder again and serves a file added since, with no route state on the request", async () =>
        {
            const folder = PublicFolderBuilder.create().file("robots.txt", "x");
            const harness = harnessOver(folder, true);

            folder.file("added.txt", "added after the start");
            nowMs += 1_000;

            const sent = await harness.send("/added.txt", { headers: { Accept: PAGE_ACCEPT } });

            expect(await sent.response.text()).toBe("added after the start");
            expect(sent.context.request.route).toBeNull();
        });

        test("outside development, the fallback answers and the folder is not walked again", async () =>
        {
            const folder = PublicFolderBuilder.create().file("robots.txt", "x");
            const harness = harnessOver(folder, false);

            folder.file("added.txt", "added after the start");
            nowMs += 60_000;

            const sent = await harness.send("/added.txt", { headers: { Accept: PAGE_ACCEPT } });

            expect(await sent.response.text()).toBe("<div id=\"app\"></div>");
        });
    });
});
