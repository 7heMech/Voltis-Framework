import { relative as relativePath, sep as pathSeparator } from "node:path";

import { ServerImportInBrowserCodeError } from "@voltis/modules/View/Vite/Errors/ServerImportInBrowserCodeError";
import type { ServerImportRefusal } from "@voltis/modules/View/Vite/Types/ServerImportRefusal";

/**
 * Refuses an import of server code by the browser's code, for the
 * `voltis()` Vite plugin, which runs it on every import Vite resolves
 * for the browser.
 *
 * The browser's code is everything Vite bundles for a page: the files
 * under a `resources/` folder, and every file of the application they
 * import, such as a page-path file or a plain type file beside a
 * resource or a request. From the framework it may import the paths
 * `BROWSER_ENTRIES` lists, which today is `voltis/client` alone, since
 * the rest of the framework is server code. Bun's and Node's own modules (`bun`, `bun:`, `node:`)
 * are refused too, as no browser has them.
 *
 * What it cannot see: an import written `import type` is removed before
 * Vite resolves anything, since it brings nothing into the bundle. The
 * front-end type-check (`tsconfig.resources.json`) refuses those.
 * Imports made by packages under `node_modules` are the packages' own,
 * and are left to them.
 */
export class BrowserImportGuard
{
    public static readonly displayName: string = "BrowserImportGuard";

    /**
     * The framework paths the browser's code may import. A path added
     * here also needs an entry in the package's `exports` map, and a
     * file in `FrontEndTypeCheck/` that re-exports it, or the front-end
     * type-check refuses it.
     */
    private static readonly BROWSER_ENTRIES: readonly string[] = ["voltis/client"];

    private static readonly FRAMEWORK_PACKAGE: string = "voltis";

    /**
     * Throw `ServerImportInBrowserCodeError` when `importedPath`, imported
     * by the file at `importerFile`, is server code and the importer is
     * the application's own code. `applicationRoot` is Vite's root.
     */
    public static check(importedPath: string, importerFile: string | undefined, applicationRoot: string): void
    {
        // An entry has no importer, and a module Vite or a plugin makes
        // up has an id that is not a file.
        if (importerFile === undefined || importerFile.startsWith("\0"))
        {
            return;
        }

        const refusal = BrowserImportGuard.describeServerImport(BrowserImportGuard.withoutQuery(importedPath));

        if (refusal === null)
        {
            return;
        }

        const importerName = BrowserImportGuard.applicationPathOf(importerFile, applicationRoot);

        if (importerName === null)
        {
            return;
        }

        const message = importerName.split("/").includes("resources")
            ? BrowserImportGuard.messageForBrowserFile(importerName, importedPath, refusal)
            : BrowserImportGuard.messageForServerFile(importerName, importedPath, refusal);

        throw new ServerImportInBrowserCodeError(message, importerName, importedPath);
    }

    /**
     * What the imported path is, when it is server code, as the message
     * names it, and `null` when the browser's code may import it.
     */
    private static describeServerImport(importedPath: string): ServerImportRefusal | null
    {
        const framework = BrowserImportGuard.FRAMEWORK_PACKAGE;

        if (BrowserImportGuard.BROWSER_ENTRIES.includes(importedPath))
        {
            return null;
        }

        if (importedPath === framework || importedPath.startsWith(`${framework}/`))
        {
            return { description: "the framework's server code", isFramework: true };
        }

        if (importedPath.startsWith("@voltis/"))
        {
            return { description: "the framework's own source, which only the framework imports", isFramework: true };
        }

        if (importedPath === "bun" || importedPath.startsWith("bun:"))
        {
            return { description: "one of Bun's own modules, which no browser has", isFramework: false };
        }

        if (importedPath.startsWith("node:"))
        {
            return { description: "one of Node's own modules, which no browser has", isFramework: false };
        }

        return null;
    }

    private static messageForBrowserFile(importerName: string, importedPath: string, refusal: ServerImportRefusal): string
    {
        const importLine = `${BrowserImportGuard.quote(importerName)} imports ${BrowserImportGuard.quote(importedPath)}, ` +
            `${refusal.description}.`;

        return refusal.isFramework ? `${importLine} ${BrowserImportGuard.frameworkRule()}` : importLine;
    }

    private static messageForServerFile(importerName: string, importedPath: string, refusal: ServerImportRefusal): string
    {
        const importLine = `${BrowserImportGuard.quote(importerName)}, which the browser's code imports, imports ` +
            `${BrowserImportGuard.quote(importedPath)}, ${refusal.description}.`;
        const serverFileRule = "A server file the browser's code imports, such as a page-path file or a plain type file " +
            "beside a resource or a request, becomes part of the browser's code, so it imports nothing the server runs on.";

        return refusal.isFramework
            ? `${importLine} ${serverFileRule} ${BrowserImportGuard.frameworkRule()}`
            : `${importLine} ${serverFileRule}`;
    }

    /**
     * The sentence naming the framework paths the browser's code may
     * import: `"voltis/client"` alone, or a list such as `"a", "b" or "c"`.
     */
    private static frameworkRule(): string
    {
        const quotedEntries = BrowserImportGuard.BROWSER_ENTRIES.map((entry) => BrowserImportGuard.quote(entry));
        const allowedPaths = new Intl.ListFormat("en-GB", { type: "disjunction" }).format(quotedEntries);

        return `From the framework, the browser's code can import ${allowedPaths} and nothing else.`;
    }

    /**
     * A file's path from the application's root, written with `/`, or
     * `null` when the file is not the application's own: outside its
     * root, or a package's under `node_modules`.
     */
    private static applicationPathOf(file: string, applicationRoot: string): string | null
    {
        const segments = relativePath(applicationRoot, BrowserImportGuard.withoutQuery(file)).split(pathSeparator);

        if (segments[0] === ".." || segments.includes("node_modules"))
        {
            return null;
        }

        return segments.join("/");
    }

    /** A path or an id with any query Vite added (`?vue&type=script`) taken off. */
    private static withoutQuery(pathOrId: string): string
    {
        const queryStart = pathOrId.indexOf("?");

        return queryStart === -1 ? pathOrId : pathOrId.slice(0, queryStart);
    }

    /**
     * A path quoted for the message, with every control character written
     * as an escape: the path is a file's name, which the terminal Vite
     * prints the message to would otherwise act on.
     */
    private static quote(text: string): string
    {
        return JSON.stringify(text).replace(
            /[\u007F-\u009F]/g,
            (controlCharacter) => `\\u${controlCharacter.charCodeAt(0).toString(16).padStart(4, "0")}`
        );
    }
}
