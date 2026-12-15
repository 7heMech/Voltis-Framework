import { existsSync, realpathSync } from "node:fs";
import {
    basename as basenamePath,
    dirname as dirnamePath,
    isAbsolute as isAbsolutePath,
    join as joinPath,
    relative as relativePath,
    sep as pathSeparator,
} from "node:path";

import { ServerFileInBrowserBuildError } from "#voltis/modules/View/Vite/Errors/ServerFileInBrowserBuildError";
import { ServerImportInBrowserCodeError } from "#voltis/modules/View/Vite/Errors/ServerImportInBrowserCodeError";
import type { ServerImportRefusal } from "#voltis/modules/View/Vite/Types/ServerImportRefusal";

/**
 * Refuses an import of server code by the browser's code, for the
 * `voltis()` Vite plugin, whose hooks (`BrowserCodeGuardPlugin`) run it
 * on every import Vite resolves for the browser, on every file a
 * `new URL(…, import.meta.url)` names, and on every file the build is
 * about to write, in a page's bundle and in each worker's.
 *
 * The browser's code is everything Vite bundles for a page: the files
 * under a `resources/` folder, and every file of the application they
 * import, such as a page-path file or a plain type file beside a
 * resource or a request. From the framework it may import the paths
 * `BROWSER_ENTRIES` lists, which today is `voltis/client` alone, since
 * the rest of the framework is server code. Bun's and Node's own modules (`bun`, `bun:`, `node:`)
 * are refused too, as no browser has them.
 *
 * The files only the server reads are refused by where an import lands,
 * however it is written (a relative path, an alias, a query such as
 * `?raw`): the app's configuration (`config/`, and a module's own
 * `config/` folder), its environment (`env.schema.ts`, and `.env` and
 * every `.env.*` file beside it), and the files that start it
 * (`bootstrap/`, `main.ts`). Each can hold secrets, or reads them, so
 * none of it is ever part of the browser's code, whether or not it
 * imports anything from the framework. The names are compared without
 * regard to case, since a file system that ignores case finds
 * `Config/auth.ts` as well, and both paths are compared as the file
 * system holds them, through any symbolic link.
 *
 * What it cannot see: an import written `import type` is removed before
 * Vite resolves anything, since it brings nothing into the bundle. The
 * front-end type-check (`tsconfig.resources.json`) refuses those.
 * Imports made by packages under `node_modules` are the packages' own,
 * and are left to them. A file a stylesheet brings in with `url()` or
 * `@import` is read by Vite's own resolver, which no plugin is asked
 * about, and a small one is written into the stylesheet as it is, so
 * neither check sees it.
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

    /** The sentence that ends the message for a file only the server reads. */
    private static readonly SERVER_ONLY_FILE_RULE: string =
        "The app's configuration, its environment and the files that start it are read by the server alone, and are " +
        "never part of the browser's code, since they can hold secrets.";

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

        BrowserImportGuard.refuse(importedPath, importerFile, applicationRoot, refusal);
    }

    /**
     * Throw `ServerImportInBrowserCodeError` when `resolvedFile`, the file
     * Vite resolved `importedPath` to, is one only the server reads and
     * the importer is the application's own code. It is called once Vite
     * has resolved the import, so the file is checked however the import
     * was written.
     */
    public static checkResolvedFile(
        importedPath: string,
        resolvedFile: string,
        importerFile: string | undefined,
        applicationRoot: string
    ): void
    {
        if (importerFile === undefined || importerFile.startsWith("\0") || resolvedFile.startsWith("\0"))
        {
            return;
        }

        const resolvedName = BrowserImportGuard.applicationPathOf(resolvedFile, applicationRoot);

        if (resolvedName === null)
        {
            return;
        }

        const refusal = BrowserImportGuard.describeServerOnlyFile(resolvedName);

        if (refusal === null)
        {
            return;
        }

        BrowserImportGuard.refuse(importedPath, importerFile, applicationRoot, refusal);
    }

    /**
     * Throw `ServerFileInBrowserBuildError` when `bundledFile`, a module
     * or the source of an asset in `outputFileName`, a file the build is
     * about to write for the browser, is one only the server reads. A
     * module Vite or a plugin makes up has an id that is not a file's
     * path, and is passed over.
     */
    public static checkBundledFile(bundledFile: string, outputFileName: string, applicationRoot: string): void
    {
        const filePath = BrowserImportGuard.withoutQuery(bundledFile);

        if (isAbsolutePath(filePath) === false)
        {
            return;
        }

        const applicationPath = BrowserImportGuard.applicationPathOf(filePath, applicationRoot);

        if (applicationPath === null)
        {
            return;
        }

        const refusal = BrowserImportGuard.describeServerOnlyFile(applicationPath);

        if (refusal === null)
        {
            return;
        }

        const quotedOutput = BrowserImportGuard.quote(outputFileName);
        const message = [
            `The build would write ${refusal.description} into ${quotedOutput}, a file of the browser's code.`,
            "Something in the browser's code refers to the file in a way the voltis() plugin does not check as the " +
                "file is resolved, such as a stylesheet's url().",
            ...refusal.ruleSentences,
        ].join(" ");

        throw new ServerFileInBrowserBuildError(message, applicationPath, outputFileName);
    }

    /**
     * Whether `moduleId` is a file of the application's own code: under
     * its root, and not a package's under `node_modules`. A module Vite
     * or a plugin makes up is not.
     */
    public static isApplicationModule(moduleId: string, applicationRoot: string): boolean
    {
        const filePath = BrowserImportGuard.withoutQuery(moduleId);

        return isAbsolutePath(filePath) && BrowserImportGuard.applicationPathOf(filePath, applicationRoot) !== null;
    }

    /** A path or an id with any query Vite added (`?vue&type=script`) taken off. */
    public static withoutQuery(pathOrId: string): string
    {
        const queryStart = pathOrId.indexOf("?");

        return queryStart === -1 ? pathOrId : pathOrId.slice(0, queryStart);
    }

    /**
     * Throw the refusal for an import the importer made, unless the
     * importer is not the application's own code.
     */
    private static refuse(
        importedPath: string,
        importerFile: string,
        applicationRoot: string,
        refusal: ServerImportRefusal
    ): void
    {
        const importerName = BrowserImportGuard.applicationPathOf(importerFile, applicationRoot);

        if (importerName === null)
        {
            return;
        }

        const importedName = BrowserImportGuard.importedNameOf(importedPath, applicationRoot);
        const message = importerName.split("/").includes("resources")
            ? BrowserImportGuard.messageForBrowserFile(importerName, importedName, refusal)
            : BrowserImportGuard.messageForServerFile(importerName, importedName, refusal);

        throw new ServerImportInBrowserCodeError(message, importerName, importedName);
    }

    /**
     * The imported path as the message names it: as it was written, or,
     * when Vite has already turned an alias into a file's full path, that
     * file's path from the application's root, with any query kept.
     */
    private static importedNameOf(importedPath: string, applicationRoot: string): string
    {
        const pathWithoutQuery = BrowserImportGuard.withoutQuery(importedPath);

        if (isAbsolutePath(pathWithoutQuery) === false)
        {
            return importedPath;
        }

        const applicationPath = BrowserImportGuard.applicationPathOf(pathWithoutQuery, applicationRoot);

        return applicationPath === null ? importedPath : `${applicationPath}${importedPath.slice(pathWithoutQuery.length)}`;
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
            return { description: "the framework's server code", ruleSentences: [BrowserImportGuard.frameworkRule()] };
        }

        if (importedPath.startsWith("#voltis/"))
        {
            return {
                description: "the framework's own source, which only the framework imports",
                ruleSentences: [BrowserImportGuard.frameworkRule()],
            };
        }

        if (importedPath === "bun" || importedPath.startsWith("bun:"))
        {
            return { description: "one of Bun's own modules, which no browser has", ruleSentences: [] };
        }

        if (importedPath.startsWith("node:"))
        {
            return { description: "one of Node's own modules, which no browser has", ruleSentences: [] };
        }

        return null;
    }

    /**
     * What a file of the application is, when only the server reads it,
     * as the message names it, and `null` when the browser's code may
     * import it. `applicationPath` is the file's path from the
     * application's root, written with `/`.
     */
    private static describeServerOnlyFile(applicationPath: string): ServerImportRefusal | null
    {
        const segments = applicationPath.toLowerCase().split("/");
        const fileName = segments.at(-1) ?? "";
        const isAtTheRoot = segments.length === 1;
        const quotedFile = BrowserImportGuard.quote(applicationPath);
        const ruleSentences = [BrowserImportGuard.SERVER_ONLY_FILE_RULE];

        if (segments[0] === "config" && isAtTheRoot === false)
        {
            return { description: `the app's configuration file ${quotedFile}`, ruleSentences: ruleSentences };
        }

        if (segments[0] === "modules" && segments[2] === "config" && segments.length > 3)
        {
            return { description: `a module's configuration file ${quotedFile}`, ruleSentences: ruleSentences };
        }

        if (isAtTheRoot && fileName === "env.schema.ts")
        {
            return { description: `the app's environment schema ${quotedFile}`, ruleSentences: ruleSentences };
        }

        if (isAtTheRoot && (fileName === ".env" || fileName.startsWith(".env.")))
        {
            return { description: `the app's environment file ${quotedFile}, which holds its secrets`, ruleSentences: ruleSentences };
        }

        if (segments[0] === "bootstrap" && isAtTheRoot === false)
        {
            return { description: `${quotedFile}, which starts the app on the server`, ruleSentences: ruleSentences };
        }

        if (isAtTheRoot && fileName === "main.ts")
        {
            return { description: `${quotedFile}, the entry the server starts the app from`, ruleSentences: ruleSentences };
        }

        return null;
    }

    private static messageForBrowserFile(importerName: string, importedPath: string, refusal: ServerImportRefusal): string
    {
        const importLine = `${BrowserImportGuard.quote(importerName)} imports ${BrowserImportGuard.quote(importedPath)}, ` +
            `${refusal.description}.`;

        return [importLine, ...refusal.ruleSentences].join(" ");
    }

    private static messageForServerFile(importerName: string, importedPath: string, refusal: ServerImportRefusal): string
    {
        const importLine = `${BrowserImportGuard.quote(importerName)}, which the browser's code imports, imports ` +
            `${BrowserImportGuard.quote(importedPath)}, ${refusal.description}.`;
        const serverFileRule = "A server file the browser's code imports, such as a page-path file or a plain type file " +
            "beside a resource or a request, becomes part of the browser's code, so it imports nothing the server runs on.";

        return [importLine, serverFileRule, ...refusal.ruleSentences].join(" ");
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
     * root, or a package's under `node_modules`. Both are read as the
     * file system holds them, so a root reached through a symbolic link
     * and a file reached through one compare alike.
     */
    private static applicationPathOf(file: string, applicationRoot: string): string | null
    {
        const realFile = BrowserImportGuard.realPathOf(BrowserImportGuard.withoutQuery(file));
        const realRoot = BrowserImportGuard.realPathOf(applicationRoot);
        const segments = relativePath(realRoot, realFile).split(pathSeparator);

        if (segments[0] === ".." || segments.includes("node_modules"))
        {
            return null;
        }

        return segments.join("/");
    }

    /**
     * The path as the file system holds it, through any symbolic link.
     * Where nothing is at the path, as for an import written without its
     * extension, the deepest folder on it that exists is read that way
     * and the rest of the path is kept, so the path still compares with
     * the application's root. A path with no folder on it that exists,
     * as for a module Vite made up, is kept as it is.
     */
    private static realPathOf(path: string): string
    {
        if (isAbsolutePath(path) === false)
        {
            return path;
        }

        let existingPart = path;
        let missingPart = "";

        while (existsSync(existingPart) === false)
        {
            const parentFolder = dirnamePath(existingPart);

            if (parentFolder === existingPart)
            {
                return path;
            }

            missingPart = joinPath(basenamePath(existingPart), missingPart);
            existingPart = parentFolder;
        }

        return missingPart === "" ? realpathSync(existingPart) : joinPath(realpathSync(existingPart), missingPart);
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
