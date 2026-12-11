import { describe, expect, test } from "bun:test";

import { LoggerError } from "#voltis/modules/Logging/Errors/LoggerError";
import { RequestLogExclusions } from "#voltis/modules/Logging/Middleware/RequestLogExclusions";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * `logging.requests.exclude` leaves paths out of the request log. An
 * entry is a whole path, matched exactly, or a folder followed by `/*`,
 * which matches every path under it, however deep, and not the folder
 * itself or a sibling whose name starts the same. Nothing else is a
 * pattern: an entry the list cannot express is refused, so it fails the
 * boot and never sits in the list matching nothing.
 */

function excludes(entries: readonly string[], requestPath: string): boolean
{
    return new RequestLogExclusions(entries).excludes(requestPath);
}

describe("RequestLogExclusions", () =>
{
    describe("a whole path", () =>
    {
        test("leaves out exactly that path", () =>
        {
            expect(excludes(["/health"], "/health")).toBe(true);
        });

        test.each([
            ["with a trailing slash", "/health/"],
            ["a longer path", "/healthz"],
            ["a path under it", "/health/42"],
            ["another case", "/Health"],
            ["with a query string written into the path", "/health?probe=1"],
        ])("does not leave out the path %s", (_label, requestPath) =>
        {
            expect(excludes(["/health"], requestPath)).toBe(false);
        });
    });

    describe("a folder followed by /*", () =>
    {
        test.each([
            ["a file in it", "/build/app.js"],
            ["a file deep under it", "/build/assets/js/app.js"],
            ["the folder's path with its slash", "/build/"],
        ])("leaves out %s", (_label, requestPath) =>
        {
            expect(excludes(["/build/*"], requestPath)).toBe(true);
        });

        test.each([
            ["the folder's own path", "/build"],
            ["a sibling whose name starts the same", "/builder/app.js"],
            ["another case", "/Build/app.js"],
            ["the folder under another one", "/static/build/app.js"],
        ])("does not leave out %s", (_label, requestPath) =>
        {
            expect(excludes(["/build/*"], requestPath)).toBe(false);
        });

        test("/* leaves out every path", () =>
        {
            for (const requestPath of ["/", "/health", "/build/app.js"])
            {
                expect(excludes(["/*"], requestPath)).toBe(true);
            }
        });
    });

    test("an empty list leaves out nothing", () =>
    {
        expect(excludes([], "/health")).toBe(false);
    });

    describe("an entry it cannot read is refused, naming the entry", () =>
    {
        test.each([
            ["no leading slash", "health"],
            ["an empty entry", ""],
        ])("%s", (_label, entry) =>
        {
            const refusal = FailureCapture.thrown(() => new RequestLogExclusions([entry]), LoggerError);

            expect(refusal.message).toBe(
                `logging.requests.exclude holds ${JSON.stringify(entry)}, which is not a request path. Each entry is a path ` +
                "starting with \"/\", such as \"/health\", or a folder followed by \"/*\", such as \"/build/*\"."
            );
        });

        test("a value that is not text, named by its type", () =>
        {
            const refusal = FailureCapture.thrown(() => new RequestLogExclusions([42 as unknown as string]), LoggerError);

            expect(refusal.message).toStartWith("logging.requests.exclude holds a value of type number, which is not a request path.");
        });

        test.each([
            ["a * mid-path", "/a/*/b"],
            ["**", "/build/**"],
            ["a suffix pattern", "/assets/*.css"],
            ["a * before the final /*", "/a*/*"],
            ["a * with no slash before it", "/build*"],
        ])("%s, whose * is not a final /*", (_label, entry) =>
        {
            const refusal = FailureCapture.thrown(() => new RequestLogExclusions([entry]), LoggerError);

            expect(refusal.message).toStartWith(`logging.requests.exclude holds ${JSON.stringify(entry)}, whose "*" is not a final "/*".`);
        });

        test("a control character in an entry is written escaped in the message", () =>
        {
            const entry = "\x1b[31m";
            const refusal = FailureCapture.thrown(() => new RequestLogExclusions([entry]), LoggerError);

            expect(entry.charCodeAt(0)).toBe(0x1b);
            expect(refusal.message).toContain("\"\\u001b[31m\"");
            expect(refusal.message).not.toContain("\x1b");
        });
    });
});
