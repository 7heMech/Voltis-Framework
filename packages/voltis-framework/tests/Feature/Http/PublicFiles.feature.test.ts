import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { log } from "@voltis/modules/Logging/main";
import { KeepAliveConnection } from "@voltis/modules/Testing/Internal/Http/KeepAliveConnection";
import type { RawHttpResponse } from "@voltis/modules/Testing/Internal/Http/KeepAliveConnection";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { LogFileReader } from "../Support/LogFileReader";
import { ViewAppFixture } from "../Support/ViewAppFixture";

/**
 * The files of an application's `public/` folder, served by a real
 * application over a socket: the views scenario (`ViewAppFixture`), whose
 * `public/` holds `robots.txt` and `css/site.css`.
 *
 * The paths that must not be served are sent exactly as written, over a
 * raw connection: a client's URL parser, `fetch()`'s included, removes
 * `..` before a request is sent, so only a raw request line shows what
 * the server does with one. What a case aims at outside `public/` (the
 * app's config, a module's source, a file the app's root holds) is
 * checked for in the body by a phrase only that file holds, so a `404`
 * that quietly carried the file would still fail.
 *
 * Links and dotfiles cannot be committed with a fixture, so each case
 * that needs them makes them in its composed app before the server
 * starts and walks the folder.
 */

const UUID_VERSION_4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** The stylesheet the scenario serves, as committed, to compare a range and a whole file against. */
const STYLESHEET = readFileSync(FeatureFixtureComposer.overridePath("view-app", "public/css/site.css"), "utf-8");

/** What the index logs when it has walked the public folder. */
const INDEX_BUILT_MESSAGE = "The public file index was built.";

/**
 * Lays out, in a composed app, the things outside what may be served: a
 * dotfile, a link to the app's config, a `.well-known` folder that is a
 * link to a folder outside `public/`, and a file under `shared/`.
 */
function writeFilesThatMustNotBeServed(root: string): void
{
    writeFileSync(joinPath(root, "public/.secret"), "a dotfile's secret\n", "utf-8");
    symlinkSync(joinPath(root, "config/app.ts"), joinPath(root, "public/linked.ts"));

    mkdirSync(joinPath(root, "outside-public/well-known"), { recursive: true });
    writeFileSync(joinPath(root, "outside-public/well-known/security.txt"), "Contact: through a linked folder\n", "utf-8");
    symlinkSync(joinPath(root, "outside-public/well-known"), joinPath(root, "public/.well-known"));

    mkdirSync(joinPath(root, "shared/Support"), { recursive: true });
    writeFileSync(joinPath(root, "shared/Support/private-note.ts"), "export const privateNote = \"a shared secret\";\n", "utf-8");
}

/** Serves the views scenario with the files that must not be served laid out in it. */
async function serveWithFilesThatMustNotBeServed(): Promise<FeatureApp>
{
    const root = await ViewAppFixture.compose();

    writeFilesThatMustNotBeServed(root);

    return await FeatureApp.serve(root, { kernels: ViewAppFixture.kernels() });
}

/** Sends `GET path` exactly as written, on a connection of its own, and reads the answer. */
async function sendRawGet(app: FeatureApp, path: string): Promise<RawHttpResponse>
{
    const connection = await KeepAliveConnection.open(Number(new URL(app.baseUrl).port));

    try
    {
        connection.sendGetRequest(path);

        return await connection.readNextResponse();
    }
    finally
    {
        connection.close();
    }
}

/** Whether a log record is the one the index writes when it walks the public folder. */
function isIndexBuiltRecord(entry: { readonly message: string }): boolean
{
    return entry.message === INDEX_BUILT_MESSAGE;
}

describe("public files served over a socket (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    describe("nothing outside public/ is served, with the request path sent as written", () =>
    {
        test.each([
            ["a parent segment", "/../config/app.ts", "appConfig"],
            ["a parent segment written as percent-encoded dots", "/%2e%2e/config/app.ts", "appConfig"],
            ["parent segments below a real folder", "/css/../../config/app.ts", "appConfig"],
            ["encoded parent segments below a real folder", "/css/%2e%2e/%2e%2e/config/app.ts", "appConfig"],
            ["a parent segment with encoded slashes", "/..%2fconfig%2fapp.ts", "appConfig"],
            ["parent segments with encoded backslashes", "/css/..%5c..%5cconfig%5capp.ts", "appConfig"],
            ["parent segments with backslashes", "/css/..\\..\\config\\app.ts", "appConfig"],
            ["a file of the app's config", "/config/app.ts", "appConfig"],
            ["a module's source", "/modules/Pages/PagesModule.ts", "class PagesModule"],
            ["a file under shared/", "/shared/Support/private-note.ts", "a shared secret"],
            ["a file in the app's root", "/tsconfig.json", "compilerOptions"],
            ["a public file asked for through the folder's own name", "/public/robots.txt", "User-agent"],
            ["a dotfile", "/.secret", "a dotfile's secret"],
            ["a dotfile written with an encoded dot", "/%2esecret", "a dotfile's secret"],
            ["a link to a file outside public/", "/linked.ts", "appConfig"],
            ["a file in a .well-known folder that is a link", "/.well-known/security.txt", "Contact: through a linked folder"],
        ])("%s is a 404 that holds nothing of the file", async (_label, requestPath, phraseOnlyTheFileHolds) =>
        {
            const app = await serveWithFilesThatMustNotBeServed();

            const answer = await sendRawGet(app, requestPath);

            expect(answer.statusLine).toBe("HTTP/1.1 404 Not Found");
            expect(answer.body).not.toContain(phraseOnlyTheFileHolds);
        });

        test("a file the walk found, replaced by a link to the app's config after the server started, is a 404 that holds nothing of the config", async () =>
        {
            const root = await ViewAppFixture.compose();
            const app = await FeatureApp.serve(root, { kernels: ViewAppFixture.kernels() });

            rmSync(joinPath(root, "public/css/site.css"));
            symlinkSync(joinPath(root, "config/app.ts"), joinPath(root, "public/css/site.css"));

            const answer = await sendRawGet(app, "/css/site.css");

            expect(answer.statusLine).toBe("HTTP/1.1 404 Not Found");
            expect(answer.body).not.toContain("appConfig");
        });

        test("a folder the walk found, replaced by a link to a folder outside public/ after the server started, serves nothing through it", async () =>
        {
            const root = await ViewAppFixture.compose();
            const app = await FeatureApp.serve(root, { kernels: ViewAppFixture.kernels() });

            mkdirSync(joinPath(root, "outside-public/css"), { recursive: true });
            writeFileSync(joinPath(root, "outside-public/css/site.css"), "a stylesheet outside public/\n", "utf-8");
            rmSync(joinPath(root, "public/css"), { recursive: true, force: true });
            symlinkSync(joinPath(root, "outside-public/css"), joinPath(root, "public/css"));

            const answer = await sendRawGet(app, "/css/site.css");

            expect(answer.statusLine).toBe("HTTP/1.1 404 Not Found");
            expect(answer.body).not.toContain("a stylesheet outside public/");
        });

        test("the files that are served are served through the same connection type, so a 404 above is the server's answer and not the connection's", async () =>
        {
            const app = await serveWithFilesThatMustNotBeServed();

            const robots = await sendRawGet(app, "/robots.txt");
            const stylesheet = await sendRawGet(app, "/css/site.css");

            expect([robots.statusLine, robots.body]).toEqual(["HTTP/1.1 200 OK", "User-agent: *\nDisallow:\n"]);
            expect([stylesheet.statusLine, stylesheet.body]).toEqual(["HTTP/1.1 200 OK", STYLESHEET]);
        });
    });

    test("a public file's response carries the security headers and the request's id, and sets no cookie", async () =>
    {
        const app = await FeatureApp.serve(await ViewAppFixture.compose(), { kernels: ViewAppFixture.kernels() });

        const response = await app.fetch("/robots.txt");

        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
        expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
        expect(response.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
        expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
        expect(response.headers.get("Content-Security-Policy")).toStartWith("default-src 'self'; script-src 'self' 'nonce-");
        expect(response.headers.get("X-Request-Id")).toMatch(UUID_VERSION_4);
        expect(response.headers.get("Set-Cookie")).toBeNull();
        expect(await response.text()).toBe("User-agent: *\nDisallow:\n");
    });

    describe("validators and ranges", () =>
    {
        test("a repeat that sends the file's validator back is a 304 with no body", async () =>
        {
            const app = await FeatureApp.serve(await ViewAppFixture.compose(), { kernels: ViewAppFixture.kernels() });

            const first = await app.fetch("/css/site.css");
            const validator = first.headers.get("ETag") ?? "";
            const repeat = await app.fetch("/css/site.css", { headers: { "If-None-Match": validator } });

            expect(validator).toStartWith("W/\"");
            expect([first.status, first.headers.get("Cache-Control"), await first.text()]).toEqual([200, "public, no-cache", STYLESHEET]);
            expect([repeat.status, await repeat.text()]).toEqual([304, ""]);
        });

        test("a Range request is answered 206 with the bytes asked for", async () =>
        {
            const app = await FeatureApp.serve(await ViewAppFixture.compose(), { kernels: ViewAppFixture.kernels() });

            const response = await app.fetch("/css/site.css", { headers: { Range: "bytes=0-9" } });

            expect(response.status).toBe(206);
            expect(response.headers.get("Content-Range")).toBe(`bytes 0-9/${Buffer.byteLength(STYLESHEET, "utf8")}`);
            expect(await response.text()).toBe(STYLESHEET.slice(0, 10));
        });

        test("an If-Range naming another version of the file is answered 200 with the whole file, and one naming this version 206", async () =>
        {
            const app = await FeatureApp.serve(await ViewAppFixture.compose(), { kernels: ViewAppFixture.kernels() });

            const lastModified = (await app.fetch("/css/site.css")).headers.get("Last-Modified") ?? "";
            const anotherVersion = await app.fetch("/css/site.css", { headers: { "Range": "bytes=0-9", "If-Range": "Wed, 01 Jan 2020 00:00:00 GMT" } });
            const thisVersion = await app.fetch("/css/site.css", { headers: { "Range": "bytes=0-9", "If-Range": lastModified } });

            expect([anotherVersion.status, anotherVersion.headers.get("Content-Range"), await anotherVersion.text()]).toEqual([200, null, STYLESHEET]);
            expect([thisVersion.status, await thisVersion.text()]).toEqual([206, STYLESHEET.slice(0, 10)]);
        });
    });

    describe("when the public folder is walked", () =>
    {
        test("a boot that serves nothing, as a command's does, walks no public folder", async () =>
        {
            const root = await ViewAppFixture.compose(ViewAppFixture.withJsonLogFile());

            await FeatureApp.boot(root, { kernels: ViewAppFixture.kernels() });
            log().channel("FeatureSuite").info("the boot has finished");

            const bootRecords = await LogFileReader.entriesThrough(
                joinPath(root, "storage/logs/app.log"),
                "the suite's own record, logged after the boot finished",
                (entry) => entry.message === "the boot has finished"
            );

            expect(bootRecords.some((entry) => entry.message.startsWith("Routing initialised with"))).toBe(true);
            expect(bootRecords.filter(isIndexBuiltRecord)).toEqual([]);
        });

        test("a server walks it as it starts, before it listens", async () =>
        {
            const root = await ViewAppFixture.compose(ViewAppFixture.withJsonLogFile());

            await FeatureApp.serve(root, { kernels: ViewAppFixture.kernels() });

            const serveRecords = await LogFileReader.entriesThrough(
                joinPath(root, "storage/logs/app.log"),
                "the server's started record",
                (entry) => entry.message.startsWith("HTTP server started on")
            );

            expect(serveRecords.filter(isIndexBuiltRecord)).toHaveLength(1);
        });
    });
});
