import { describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ViewError } from "@voltis/modules/View/Errors/ViewError";
import { BrowserImportGuard } from "@voltis/modules/View/Vite/BrowserImportGuard";
import { ServerImportInBrowserCodeError } from "@voltis/modules/View/Vite/Errors/ServerImportInBrowserCodeError";

/**
 * Every import Vite resolves for a page passes the guard first. The
 * browser's code is everything bundled for a page: a file under a
 * `resources/` folder, and a server file one of those imports, such as
 * a page-path file. From the framework it may import `voltis/client`
 * and nothing else, and it may import none of Bun's or Node's own
 * modules, since no browser has them. Imports made by a package, by a
 * module Vite made up, or from outside the application are not the
 * application's, and pass.
 */

const ROOT = "/app";
const BROWSER_FILE = "/app/shared/resources/main.ts";
const SERVER_FILE = "/app/modules/Calendar/Interface/Routes/calendar.pages.ts";
const FRAMEWORK_RULE = "From the framework, the browser's code can import \"voltis/client\" and nothing else.";
const SERVER_FILE_RULE = "A server file the browser's code imports, such as a page-path file or a plain type file beside a resource " +
    "or a request, becomes part of the browser's code, so it imports nothing the server runs on.";

function refusalOf(importedPath: string, importerFile: string): ServerImportInBrowserCodeError
{
    return FailureCapture.thrown(() => BrowserImportGuard.check(importedPath, importerFile, ROOT), ServerImportInBrowserCodeError);
}

describe("BrowserImportGuard", () =>
{
    describe("an import of server code by a browser file", () =>
    {
        test.each([
            ["the framework's root", "voltis", "the framework's server code", true],
            ["a framework path", "voltis/http", "the framework's server code", true],
            ["a framework path with a query", "voltis/http?raw", "the framework's server code", true],
            ["the framework's own source", "@voltis/modules/Http/main", "the framework's own source, which only the framework imports", true],
            ["Bun", "bun", "one of Bun's own modules, which no browser has", false],
            ["one of Bun's modules", "bun:sqlite", "one of Bun's own modules, which no browser has", false],
            ["one of Node's modules", "node:path", "one of Node's own modules, which no browser has", false],
        ])("of %s is refused, naming the file and the import, with the framework's rule only for the framework", (_label, importedPath, description, isFramework) =>
        {
            const refusal = refusalOf(importedPath, BROWSER_FILE);
            const importLine = `"shared/resources/main.ts" imports ${JSON.stringify(importedPath)}, ${description}.`;

            expect(refusal.message).toBe(isFramework ? `${importLine} ${FRAMEWORK_RULE}` : importLine);
            expect(refusal.importerPath).toBe("shared/resources/main.ts");
            expect(refusal.importedPath).toBe(importedPath);
        });

        test("a component's script, which Vite names with a query, is named by its file", () =>
        {
            const refusal = refusalOf("bun:sqlite", "/app/modules/Calendar/resources/pages/Index.vue?vue&type=script&setup=true&lang.ts");

            expect(refusal.importerPath).toBe("modules/Calendar/resources/pages/Index.vue");
            expect(refusal.message).toStartWith("\"modules/Calendar/resources/pages/Index.vue\" imports \"bun:sqlite\"");
        });
    });

    describe("an import of server code by a server file the browser's code imports", () =>
    {
        test("of a framework path is refused with the server file's rule and the framework's", () =>
        {
            expect(refusalOf("voltis/http", SERVER_FILE).message).toBe(
                "\"modules/Calendar/Interface/Routes/calendar.pages.ts\", which the browser's code imports, imports \"voltis/http\", " +
                `the framework's server code. ${SERVER_FILE_RULE} ${FRAMEWORK_RULE}`
            );
        });

        test("of a runtime module is refused with the server file's rule and not the framework's", () =>
        {
            expect(refusalOf("node:fs", "/app/modules/Calendar/Interface/Resources/EventJson.ts").message).toBe(
                "\"modules/Calendar/Interface/Resources/EventJson.ts\", which the browser's code imports, imports \"node:fs\", " +
                `one of Node's own modules, which no browser has. ${SERVER_FILE_RULE}`
            );
        });

        test("a folder whose name only starts with resources is not a resources folder", () =>
        {
            expect(refusalOf("voltis/http", "/app/modules/Calendar/resourcesOld/main.ts").message).toContain("which the browser's code imports");
        });
    });

    describe("what passes", () =>
    {
        test.each([
            ["the browser client", "voltis/client"],
            ["the browser client with a query", "voltis/client?raw"],
            ["a package", "vue"],
            ["a package's path", "vue-router/auto"],
            ["a package whose name starts with the framework's", "voltis-ui"],
            ["a scope whose name starts with the framework's", "@voltis-ui/button"],
            ["a package named node", "node"],
            ["a package whose name starts with bun", "bunyan"],
            ["a relative path", "./App.vue"],
            ["an alias Vite already resolved to a file", "/app/modules/Calendar/Interface/Routes/calendar.pages.ts"],
        ])("an import of %s passes", (_label, importedPath) =>
        {
            expect(() => BrowserImportGuard.check(importedPath, BROWSER_FILE, ROOT)).not.toThrow();
        });

        test.each([
            ["an entry, which has no importer", undefined],
            ["a module Vite made up, whose id starts with NUL", "\u0000virtual:voltis"],
            ["a file outside the application's root", "/elsewhere/main.ts"],
            ["a package's own file", "/app/node_modules/some-package/index.js"],
            ["a package's file nested under another", "/app/shared/node_modules/some-package/index.js"],
        ])("server code imported by %s passes, as it is not the application's", (_label, importerFile) =>
        {
            expect(() => BrowserImportGuard.check("node:fs", importerFile, ROOT)).not.toThrow();
        });
        test("a module Vite made up passes even where its id, read as a path, would lie inside the application's root", () =>
        {
            // A path that does not start with "/" is read from the working
            // folder, so with that folder as the root, the made-up id is
            // one the outside-the-root check would let through.
            expect(() => BrowserImportGuard.check("node:fs", "\u0000virtual:voltis", process.cwd())).not.toThrow();
        });
    });

    describe("text from outside the process", () =>
    {
        test("a control character in either path is written as an escape in the message", () =>
        {
            const refusal = refusalOf("node:\u001bpath", "/app/shared/resources/ma\u001bin\u0085.ts");

            expect(refusal.message).toBe("\"shared/resources/ma\\u001bin\\u0085.ts\" imports \"node:\\u001bpath\", one of Node's own modules, which no browser has.");
            expect(refusal.message).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/u);
        });
    });

    describe("ServerImportInBrowserCodeError", () =>
    {
        test("carries its code, its names and the two paths, and is a ViewError", () =>
        {
            const refusal = refusalOf("voltis/http", BROWSER_FILE);

            expect(refusal).toBeInstanceOf(ViewError);
            expect(refusal.code).toBe("view-server-import-in-browser-code");
            expect(refusal.name).toBe("ServerImportInBrowserCodeError");
            expect(ServerImportInBrowserCodeError.displayName).toBe("ServerImportInBrowserCodeError");
        });
    });
});
