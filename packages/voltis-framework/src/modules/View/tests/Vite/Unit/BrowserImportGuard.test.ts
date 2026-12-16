import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ViewError } from "#voltis/modules/View/Errors/ViewError";
import { BrowserImportGuard } from "#voltis/modules/View/Vite/BrowserImportGuard";
import { ServerFileInBrowserBuildError } from "#voltis/modules/View/Vite/Errors/ServerFileInBrowserBuildError";
import { ServerImportInBrowserCodeError } from "#voltis/modules/View/Vite/Errors/ServerImportInBrowserCodeError";

/**
 * Every import Vite resolves for a page passes the guard first. The
 * browser's code is everything bundled for a page: a file under a
 * `resources/` folder, and a server file one of those imports, such as
 * a page-path file. From the framework it may import `voltis/client`
 * and nothing else, and it may import none of Bun's or Node's own
 * modules, since no browser has them. Imports made by a package, by a
 * module Vite made up, or from outside the application are not the
 * application's, and pass. Once Vite has resolved an import, the file
 * it reached is checked too: the app's configuration, its environment
 * and the files that start it can hold secrets, so the browser's code
 * may reach none of them, however the import was written. The build's
 * last check holds every file the build is about to write to the same
 * rule, so such a file fails the build however Vite brought it in.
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

const SERVER_ONLY_FILE_RULE = "The app's configuration, its environment and the files that start it are read by the server alone, " +
    "and are never part of the browser's code, since they can hold secrets.";

/** The refusal of an import that `importedPath` wrote and Vite resolved to `resolvedFile`. */
function refusalOfResolved(importedPath: string, resolvedFile: string, importerFile: string, applicationRoot: string = ROOT): ServerImportInBrowserCodeError
{
    return FailureCapture.thrown(
        () => BrowserImportGuard.checkResolvedFile(importedPath, resolvedFile, importerFile, applicationRoot),
        ServerImportInBrowserCodeError
    );
}

/** Temp dirs a case made on disk, removed after each case. */
const madeDirectories: string[] = [];

function writeFileUnder(root: string, relativePath: string, content: string): string
{
    const file = joinPath(root, relativePath);

    mkdirSync(joinPath(file, ".."), { recursive: true });
    writeFileSync(file, content, "utf-8");

    return file;
}

describe("BrowserImportGuard", () =>
{
    describe("an import of server code by a browser file", () =>
    {
        test.each([
            ["the framework's root", "voltis", "the framework's server code", true],
            ["a framework path", "voltis/http", "the framework's server code", true],
            ["a framework path with a query", "voltis/http?raw", "the framework's server code", true],
            ["the framework's own source", "#voltis/modules/Http/main", "the framework's own source, which only the framework imports", true],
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
            ["a package in the scope named after the framework", "@voltis/button"],
            ["a # path whose name starts with the framework's", "#voltis-ui/button"],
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

    describe("an import that reaches a file only the server reads", () =>
    {
        afterEach(() =>
        {
            for (const directory of madeDirectories.splice(0))
            {
                rmSync(directory, { recursive: true, force: true });
            }
        });

        test.each([
            ["the app's configuration", "/app/config/auth.ts", "the app's configuration file \"config/auth.ts\""],
            ["a file in a folder of the app's configuration", "/app/config/mail/templates.ts", "the app's configuration file \"config/mail/templates.ts\""],
            ["a module's configuration", "/app/modules/Calendar/config/calendar.ts", "a module's configuration file \"modules/Calendar/config/calendar.ts\""],
            ["the environment schema", "/app/env.schema.ts", "the app's environment schema \"env.schema.ts\""],
            ["the environment file", "/app/.env", "the app's environment file \".env\", which holds its secrets"],
            ["an environment file of one environment", "/app/.env.production", "the app's environment file \".env.production\", which holds its secrets"],
            ["a file that starts the app", "/app/bootstrap/App.ts", "\"bootstrap/App.ts\", which starts the app on the server"],
            ["the server's entry", "/app/main.ts", "\"main.ts\", the entry the server starts the app from"],
        ])("of %s is refused from a browser file, naming the import as written and the file it reached", (_label, resolvedFile, description) =>
        {
            const refusal = refusalOfResolved("@app/somewhere", resolvedFile, BROWSER_FILE);

            expect(refusal.message).toBe(`"shared/resources/main.ts" imports "@app/somewhere", ${description}. ${SERVER_ONLY_FILE_RULE}`);
            expect(refusal.importerPath).toBe("shared/resources/main.ts");
            expect(refusal.importedPath).toBe("@app/somewhere");
        });

        test("a query on the resolved file, such as ?raw, which would bring the file's text in, is refused by the file", () =>
        {
            const refusal = refusalOfResolved("../../.env?raw", "/app/.env?raw", BROWSER_FILE);

            expect(refusal.message).toStartWith("\"shared/resources/main.ts\" imports \"../../.env?raw\", the app's environment file \".env\"");
        });

        test.each([
            ["a folder", "/app/Config/auth.ts"],
            ["a file", "/app/ENV.SCHEMA.TS"],
            ["an environment file", "/app/.Env.Local"],
            ["a module's folder", "/app/modules/Calendar/CONFIG/calendar.ts"],
        ])("a name in another case is refused, as a file system that ignores case finds it: %s", (_label, resolvedFile) =>
        {
            expect(refusalOfResolved("./x", resolvedFile, BROWSER_FILE).message).toContain(SERVER_ONLY_FILE_RULE);
        });

        test("an alias Vite already turned into a full path is named from the application's root, with its query", () =>
        {
            const refusal = refusalOfResolved("/app/modules/Calendar/config/calendar?raw", "/app/modules/Calendar/config/calendar.ts?raw", BROWSER_FILE);

            expect(refusal.importedPath).toBe("modules/Calendar/config/calendar?raw");
            expect(refusal.message).toStartWith("\"shared/resources/main.ts\" imports \"modules/Calendar/config/calendar?raw\", a module's configuration file");
        });

        test("a full path outside the application's root is named as it was written", () =>
        {
            const refusal = refusalOfResolved("/elsewhere/settings", "/app/config/auth.ts", BROWSER_FILE);

            expect(refusal.importedPath).toBe("/elsewhere/settings");
        });

        test("a server file the browser's code imports is refused with the server file's rule and the server-only rule", () =>
        {
            expect(refusalOfResolved("@config/auth", "/app/config/auth.ts", SERVER_FILE).message).toBe(
                "\"modules/Calendar/Interface/Routes/calendar.pages.ts\", which the browser's code imports, imports \"@config/auth\", " +
                `the app's configuration file "config/auth.ts". ${SERVER_FILE_RULE} ${SERVER_ONLY_FILE_RULE}`
            );
        });

        test.each([
            ["a page-path file", "/app/modules/Calendar/Interface/Routes/calendar.pages.ts"],
            ["a plain type file", "/app/modules/Users/Interface/Resources/UserJson.ts"],
            ["a file whose name starts with config", "/app/shared/resources/configuration.ts"],
            ["a folder named config inside a module's browser code", "/app/modules/Calendar/resources/config/colours.ts"],
            ["a folder whose name only starts with config", "/app/configs/menu.ts"],
            ["a file named main.ts that is not the server's entry", "/app/shared/resources/main.ts"],
            ["a file whose name only starts with .env", "/app/.environment-notes.ts"],
            ["a file named .env inside a folder", "/app/shared/resources/.env"],
            ["a folder named bootstrap inside a module's browser code", "/app/modules/Calendar/resources/bootstrap/start.ts"],
            ["a package's own config file", "/app/node_modules/some-package/config/index.js"],
            ["a file outside the application's root", "/elsewhere/config/auth.ts"],
            ["a module Vite made up", "\u0000virtual:config"],
        ])("an import that reaches %s passes", (_label, resolvedFile) =>
        {
            expect(() => BrowserImportGuard.checkResolvedFile("./x", resolvedFile, BROWSER_FILE, ROOT)).not.toThrow();
        });

        test.each([
            ["an entry, which has no importer", undefined],
            ["a module Vite made up", "\u0000virtual:voltis"],
            ["a package's own file", "/app/node_modules/some-package/index.js"],
        ])("a file only the server reads, reached by %s, passes, as the import is not the application's", (_label, importerFile) =>
        {
            expect(() => BrowserImportGuard.checkResolvedFile("./x", "/app/config/auth.ts", importerFile, ROOT)).not.toThrow();
        });

        test("a root reached through a symbolic link is compared as the file system holds it, so its configuration is still refused", () =>
        {
            const realRoot = mkdtempSync(joinPath(tmpdir(), "voltis-browser-import-guard-"));
            const linkFolder = mkdtempSync(joinPath(tmpdir(), "voltis-browser-import-guard-link-"));
            const linkedRoot = joinPath(linkFolder, "app");

            madeDirectories.push(realRoot, linkFolder);
            symlinkSync(realRoot, linkedRoot);

            const configFile = writeFileUnder(realRoot, "config/auth.ts", "export const authConfig = {};\n");
            const browserFile = writeFileUnder(realRoot, "shared/resources/main.ts", "export {};\n");

            expect(refusalOfResolved("../../config/auth", configFile, browserFile, linkedRoot).message).toContain("the app's configuration file \"config/auth.ts\"");
        });

        test("a browser file that is a symbolic link to the configuration is refused by the file it reaches", () =>
        {
            const root = mkdtempSync(joinPath(tmpdir(), "voltis-browser-import-guard-"));

            madeDirectories.push(root);

            writeFileUnder(root, "config/auth.ts", "export const authConfig = {};\n");
            mkdirSync(joinPath(root, "shared/resources"), { recursive: true });
            symlinkSync(joinPath(root, "config/auth.ts"), joinPath(root, "shared/resources/settings.ts"));
            const browserFile = writeFileUnder(root, "shared/resources/main.ts", "export {};\n");

            expect(refusalOfResolved("./settings", joinPath(root, "shared/resources/settings.ts"), browserFile, root).message)
                .toContain("the app's configuration file \"config/auth.ts\"");
        });
    });

    describe("a file the build is about to write for the browser", () =>
    {
        const BUNDLE_RULE = "Something in the browser's code refers to the file in a way the voltis() plugin does not check as " +
            "the file is resolved, such as a stylesheet's url().";

        function refusalOfBundled(bundledFile: string, outputFileName: string = "assets/main-a1b2.js"): ServerFileInBrowserBuildError
        {
            return FailureCapture.thrown(
                () => BrowserImportGuard.checkBundledFile(bundledFile, outputFileName, ROOT),
                ServerFileInBrowserBuildError
            );
        }

        test.each([
            ["the app's configuration", "/app/config/database.ts", "the app's configuration file \"config/database.ts\""],
            ["a module's configuration", "/app/modules/Calendar/config/calendar.ts", "a module's configuration file \"modules/Calendar/config/calendar.ts\""],
            ["the environment file", "/app/.env", "the app's environment file \".env\", which holds its secrets"],
            ["the environment schema", "/app/env.schema.ts", "the app's environment schema \"env.schema.ts\""],
            ["a file that starts the app", "/app/bootstrap/App.ts", "\"bootstrap/App.ts\", which starts the app on the server"],
            ["the server's entry", "/app/main.ts", "\"main.ts\", the entry the server starts the app from"],
        ])("holding %s is refused, naming the file and the build file it would be written into", (_label, bundledFile, description) =>
        {
            const refusal = refusalOfBundled(bundledFile);

            expect(refusal.message).toBe(
                `The build would write ${description} into "assets/main-a1b2.js", a file of the browser's code. ${BUNDLE_RULE} ${SERVER_ONLY_FILE_RULE}`
            );
            expect(refusal.filePath).toBe(bundledFile.slice("/app/".length));
            expect(refusal.outputFileName).toBe("assets/main-a1b2.js");
        });

        test("a module with a query, such as ?raw, is refused by its file", () =>
        {
            expect(refusalOfBundled("/app/.env?raw").filePath).toBe(".env");
        });

        test.each([
            ["a browser file", "/app/shared/resources/main.ts"],
            ["a page-path file", "/app/modules/Calendar/Interface/Routes/calendar.pages.ts"],
            ["a package's own config file", "/app/node_modules/some-package/config/index.js"],
            ["a file outside the application's root", "/elsewhere/config/auth.ts"],
            ["a module Vite made up, whose id starts with NUL", "\u0000vite/preload-helper.js"],
            ["a module whose id is not a path", "virtual:config/app"],
        ])("holding %s passes", (_label, bundledFile) =>
        {
            expect(() => BrowserImportGuard.checkBundledFile(bundledFile, "assets/main-a1b2.js", ROOT)).not.toThrow();
        });

        test("a module whose id is not a path passes even with the working folder as the root, where the id read as a path would lie inside it", () =>
        {
            expect(() => BrowserImportGuard.checkBundledFile("config/app.ts", "assets/main-a1b2.js", process.cwd())).not.toThrow();
        });

        test("a control character in the build file's name is written as an escape in the message", () =>
        {
            const refusal = refusalOfBundled("/app/.env", "assets/ma\u001bin.js");

            expect(refusal.message).toContain("into \"assets/ma\\u001bin.js\"");
            expect(refusal.message).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/u);
        });

        test("ServerFileInBrowserBuildError carries its code and its names, and is a ViewError", () =>
        {
            const refusal = refusalOfBundled("/app/.env");

            expect(refusal).toBeInstanceOf(ViewError);
            expect(refusal.code).toBe("view-server-file-in-browser-build");
            expect(refusal.name).toBe("ServerFileInBrowserBuildError");
        });
    });

    describe("which modules are the application's own", () =>
    {
        test.each([
            ["a browser file", "/app/shared/resources/main.ts", true],
            ["a component's script, which Vite names with a query", "/app/modules/Calendar/resources/pages/Index.vue?vue&type=script", true],
            ["a package's own file", "/app/node_modules/vue/index.js", false],
            ["a file outside the application's root", "/elsewhere/main.ts", false],
            ["a module Vite made up", "\u0000vite/preload-helper.js", false],
            ["a module whose id is not a path", "virtual:voltis", false],
        ])("%s counts as the application's own code: %p", (_label, moduleId, isApplicationModule) =>
        {
            expect(BrowserImportGuard.isApplicationModule(moduleId, ROOT)).toBe(isApplicationModule);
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
