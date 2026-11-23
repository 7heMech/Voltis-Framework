import { afterEach, describe, expect, test } from "bun:test";

import { Instant } from "@voltis/modules/DateTime/Instant";
import type { Context } from "@voltis/modules/Http/Context";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { PublicFileResponder } from "@voltis/modules/Http/PublicFiles/PublicFileResponder";
import type { PublicFile } from "@voltis/modules/Http/PublicFiles/Types/PublicFile";
import { LocalFile } from "@voltis/modules/Storage/LocalFile";
import { PublicFolderBuilder } from "@voltis/modules/Testing/Internal/FileSystem/PublicFolderBuilder";
import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * A public file is sent with its type, a weak validator from its size
 * and modification time, `Last-Modified`, and a cache rule by its path:
 * the front-end build's hashed files kept for a year, every other file
 * asked about before each use. A client that holds the file gets a
 * `304` whatever else it asks, a `HEAD` gets the file's length and no
 * body, and a range of a version the client no longer holds is answered
 * with the whole file.
 */

const MODIFIED_AT = Instant.fromEpochMilliseconds(1_700_000_000_000);
const CONTENT = "body { color: red; }";
const SIZE = new TextEncoder().encode(CONTENT).byteLength;
const VALIDATOR = `W/"${SIZE.toString(16)}-${MODIFIED_AT.toEpochMilliseconds().toString(16)}"`;

/** A file written to disk, served at `urlPath`. */
function publicFileAt(urlPath: string, fileName: string = "site.css", content: string = CONTENT): PublicFile
{
    const builder = PublicFolderBuilder.create().file(fileName, content);

    return { urlPath: urlPath, file: new LocalFile(builder.pathOf(fileName)) };
}

function respondTo(method: string, headers: Record<string, string>, publicFile: PublicFile): Context
{
    const context = testContext(new Request(`http://app.test${publicFile.urlPath}`, { method: method, headers: headers }));

    new PublicFileResponder().respond(context, publicFile, SIZE, MODIFIED_AT);

    return context;
}

describe("PublicFileResponder", () =>
{
    afterEach(() =>
    {
        PublicFolderBuilder.removeAll();
    });

    describe("a GET", () =>
    {
        test("is answered with the file, its type with a charset for text, its validators and the revalidated cache rule", async () =>
        {
            const context = respondTo("GET", {}, publicFileAt("/css/site.css"));
            const headers = context.response.headers;

            expect(context.response.status).toBe(HttpStatus.OK);
            expect(headers.get("Content-Type")).toBe("text/css; charset=utf-8");
            expect(headers.get("ETag")).toBe(VALIDATOR);
            expect(headers.get("Last-Modified")).toBe(MODIFIED_AT.toHttpDate());
            expect(headers.get("Cache-Control")).toBe("public, no-cache");
            expect(await new Response(context.response.body).text()).toBe(CONTENT);
        });

        test("sends a file that is not text with its type alone, and no charset", () =>
        {
            const context = respondTo("GET", {}, publicFileAt("/img/logo.png", "logo.png", "png bytes"));

            expect(context.response.headers.get("Content-Type")).toBe("image/png");
        });

        test.each([
            ["a file under /build/, whose name carries a hash of its content", "/build/assets/app-3f2a.js", "public, max-age=31536000, immutable"],
            ["a file in a folder whose name starts like build", "/builder/app.js", "public, no-cache"],
            ["a file at /build itself, outside the folder", "/build.js", "public, no-cache"],
        ])("caches %s with %j", (_label, urlPath, cacheControl) =>
        {
            expect(respondTo("GET", {}, publicFileAt(urlPath, "app.js")).response.headers.get("Cache-Control")).toBe(cacheControl);
        });
    });

    describe("a conditional request", () =>
    {
        test.each([
            ["an If-None-Match naming the file's validator", { "If-None-Match": VALIDATOR }],
            ["an If-None-Match naming it among others", { "If-None-Match": `"other", ${VALIDATOR}` }],
            ["an If-Modified-Since at the file's modification time", { "If-Modified-Since": MODIFIED_AT.toHttpDate() }],
            ["a matching If-None-Match beside a Range, which the 304 wins over", { "If-None-Match": VALIDATOR, "Range": "bytes=0-3" }],
        ])("is answered 304, with no body and no length, for %s", (_label, headers) =>
        {
            const context = respondTo("GET", headers, publicFileAt("/site.css"));

            expect(context.response.status).toBe(HttpStatus.NOT_MODIFIED);
            expect(context.response.body).toBeNull();
            expect(context.response.headers.get("Content-Length")).toBeNull();
        });

        test("with a validator for another version is answered with the file", () =>
        {
            const context = respondTo("GET", { "If-None-Match": "W/\"1-1\"" }, publicFileAt("/site.css"));

            expect(context.response.status).toBe(HttpStatus.OK);
            expect(context.response.body).not.toBeNull();
        });
    });

    describe("a HEAD", () =>
    {
        test("is answered with the GET's headers, the file's length among them, and no body", () =>
        {
            const context = respondTo("HEAD", {}, publicFileAt("/site.css"));

            expect(context.response.status).toBe(HttpStatus.OK);
            expect(context.response.headers.get("Content-Length")).toBe(String(SIZE));
            expect(context.response.headers.get("ETag")).toBe(VALIDATOR);
            expect(context.response.body).toBeNull();
        });
    });

    describe("a Range request", () =>
    {
        test("is given the file as a Blob, which Bun answers the range from with a 206", () =>
        {
            const context = respondTo("GET", { "Range": "bytes=0-3" }, publicFileAt("/site.css"));

            expect(context.response.body).toBeInstanceOf(Blob);
        });

        test("tied by If-Range to the file's own Last-Modified is given the Blob, so the range is answered", () =>
        {
            const context = respondTo("GET", { "Range": "bytes=0-3", "If-Range": MODIFIED_AT.toHttpDate() }, publicFileAt("/site.css"));

            expect(context.response.body).toBeInstanceOf(Blob);
        });

        test.each([
            ["a date that is not the file's", Instant.fromEpochMilliseconds(1_600_000_000_000).toHttpDate()],
            ["the file's own weak validator, which never matches since If-Range compares strongly", VALIDATOR],
            ["any entity tag", "\"abc\""],
        ])("tied by If-Range to %s is answered with the whole file as a stream, a 200", async (_label, ifRange) =>
        {
            const context = respondTo("GET", { "Range": "bytes=0-3", "If-Range": ifRange }, publicFileAt("/site.css"));

            expect(context.response.status).toBe(HttpStatus.OK);
            expect(context.response.body).toBeInstanceOf(ReadableStream);
            expect(await new Response(context.response.body).text()).toBe(CONTENT);
        });

        test("an If-Range with no Range asks for nothing in part, so the file goes as a Blob", () =>
        {
            const context = respondTo("GET", { "If-Range": "\"abc\"" }, publicFileAt("/site.css"));

            expect(context.response.body).toBeInstanceOf(Blob);
        });
    });
});
