import { describe, expect, test } from "bun:test";

import type { Plugin } from "vite";

import { BrowserCodeGuardPlugin } from "#voltis/modules/View/Vite/BrowserCodeGuardPlugin";
import { ServerFileInBrowserBuildError } from "#voltis/modules/View/Vite/Errors/ServerFileInBrowserBuildError";
import { ServerImportInBrowserCodeError } from "#voltis/modules/View/Vite/Errors/ServerImportInBrowserCodeError";

/**
 * The guard's two later hooks, called as Vite calls them, against a
 * scripted plugin context. Vite resolves a `new URL('<path>',
 * import.meta.url)` itself, without asking any plugin, and writes a
 * small file into the bundle as a `data:` address, so `transform` must
 * check the file each such call names, beside the module and as Vite's
 * resolving finds it. `generateBundle` is the last check, made on what
 * the build is about to write, so a file only the server reads that
 * reached the bundle by any other way still fails the build. The plugin
 * given to worker builds must carry every hook, since a worker is
 * bundled apart from the page. Each hook leaves the server's own code
 * alone. The real build and its workers are in
 * `VitePluginThroughVite.test.ts`.
 */
const ROOT = "/app";
const BROWSER_FILE = "/app/shared/resources/main.ts";

/** A call of `this.resolve()` the hook made. */
type RecordedResolveCall = {
    readonly importedPath: string;
    readonly importerFile: string | undefined;
    readonly resolveOptions: Readonly<Record<string, unknown>>;
};

/**
 * The `this` Vite gives a hook: the environment's consumer and root,
 * and a `resolve()` that stands in for the rest of Vite's resolving by
 * answering from `resolvedFiles`, recording each call.
 */
function scriptedContext(
    consumer: string,
    resolvedFiles: Readonly<Record<string, string>> = {}
): { readonly context: unknown; readonly calls: RecordedResolveCall[] }
{
    const calls: RecordedResolveCall[] = [];
    const context = {
        environment: { config: { consumer: consumer, root: ROOT } },
        resolve: async function (
            importedPath: string,
            importerFile: string | undefined,
            resolveOptions: Readonly<Record<string, unknown>>
        ): Promise<{ readonly id: string } | null>
        {
            calls.push({ importedPath: importedPath, importerFile: importerFile, resolveOptions: resolveOptions });

            const resolvedFile = resolvedFiles[importedPath];

            return resolvedFile === undefined ? null : { id: resolvedFile };
        },
    };

    return { context: context, calls: calls };
}

type TransformHandler = (this: unknown, code: string, moduleId: string) => Promise<null>;

type GenerateBundleHook = (this: unknown, outputOptions: unknown, bundle: Readonly<Record<string, unknown>>) => void;

function transformOf(plugin: Pick<Plugin, "transform">): { readonly filter: { readonly code: RegExp }; readonly handler: TransformHandler }
{
    return plugin.transform as unknown as { readonly filter: { readonly code: RegExp }; readonly handler: TransformHandler };
}

/** Run the transform hook over `code`, as the module `moduleId`, in an environment of `consumer`. */
async function transformed(
    code: string,
    options: { readonly moduleId?: string; readonly consumer?: string; readonly resolvedFiles?: Readonly<Record<string, string>> } = {}
): Promise<{ readonly result: null; readonly calls: RecordedResolveCall[] }>
{
    const { context, calls } = scriptedContext(options.consumer ?? "client", options.resolvedFiles);
    const result = await transformOf(BrowserCodeGuardPlugin.hooks()).handler.call(context, code, options.moduleId ?? BROWSER_FILE);

    return { result: result, calls: calls };
}

async function transformRefusal(code: string, resolvedFiles: Readonly<Record<string, string>> = {}): Promise<ServerImportInBrowserCodeError>
{
    try
    {
        await transformed(code, { resolvedFiles: resolvedFiles });
    }
    catch (refusal)
    {
        if (refusal instanceof ServerImportInBrowserCodeError)
        {
            return refusal;
        }

        throw refusal;
    }

    throw new Error("The transform hook was expected to refuse the module.");
}

function chunk(fileName: string, moduleIds: readonly string[]): unknown
{
    return { type: "chunk", fileName: fileName, moduleIds: moduleIds };
}

function asset(fileName: string, originalFileNames: readonly string[]): unknown
{
    return { type: "asset", fileName: fileName, originalFileNames: originalFileNames };
}

/** Run the generateBundle hook over `outputFiles`, in an environment of `consumer`. */
function checkBundle(outputFiles: readonly unknown[], consumer: string = "client"): void
{
    const { context } = scriptedContext(consumer);
    const bundle = Object.fromEntries(outputFiles.map((outputFile, index) => [String(index), outputFile]));

    (BrowserCodeGuardPlugin.hooks().generateBundle as unknown as GenerateBundleHook).call(context, {}, bundle);
}

describe("BrowserCodeGuardPlugin", () =>
{
    describe("a new URL(…, import.meta.url) in the browser's code", () =>
    {
        test("naming the environment file beside the module is refused, though Vite's resolving finds nothing, since Vite reads that file without resolving it", async () =>
        {
            const refusal = await transformRefusal("console.log(new URL('../../.env', import.meta.url).href);");

            expect(refusal.message).toStartWith("\"shared/resources/main.ts\" imports \"../../.env\", the app's environment file \".env\"");
            expect(refusal.importerPath).toBe("shared/resources/main.ts");
        });

        test("naming the configuration through an alias is refused by the file Vite's resolving finds", async () =>
        {
            const refusal = await transformRefusal(
                "const address = new URL('@config/database', import.meta.url);",
                { "@config/database": "/app/config/database.ts" }
            );

            expect(refusal.message).toContain("imports \"@config/database\", the app's configuration file \"config/database.ts\"");
        });

        test.each([
            ["double quotes", "new URL(\"../../config/app.ts\", import.meta.url)"],
            ["a template with nothing in it to fill", "new URL(`../../config/app.ts`, import.meta.url)"],
            ["spaces and a closing comma", "new   URL (\n  '../../config/app.ts' ,\n  import.meta.url ,\n)"],
            ["a worker's entry", "new Worker(new URL('../../config/app.ts', import.meta.url), { type: 'module' })"],
        ])("written with %s is refused", async (_label, code) =>
        {
            expect((await transformRefusal(code)).message).toContain("the app's configuration file \"config/app.ts\"");
        });

        test("naming a framework path is refused as an import of it is", async () =>
        {
            expect((await transformRefusal("new URL('voltis/http', import.meta.url)")).message).toContain("imports \"voltis/http\", the framework's server code");
        });

        test("in a component's text, which reaches the hook before Vue compiles it when voltis() is listed first, is refused", async () =>
        {
            const component = "<template>\n    <img :src=\"new URL('../../../../.env', import.meta.url).href\">\n</template>\n";

            await expect(transformed(component, { moduleId: "/app/modules/Calendar/resources/pages/Index.vue" })).rejects.toThrow(
                "\"modules/Calendar/resources/pages/Index.vue\" imports \"../../../../.env\", the app's environment file \".env\""
            );
        });

        test("naming an ordinary file passes, leaves the module unchanged, and asks Vite's resolving without the hook itself", async () =>
        {
            const { result, calls } = await transformed(
                "const logo = new URL('./logo.svg', import.meta.url);",
                { resolvedFiles: { "./logo.svg": "/app/shared/resources/logo.svg" } }
            );

            expect(result).toBeNull();
            expect(calls).toEqual([{ importedPath: "./logo.svg", importerFile: BROWSER_FILE, resolveOptions: { skipSelf: true } }]);
        });

        test.each([
            ["a template with a part to fill, which Vite turns into imports that resolveId checks", "new URL(`../../config/${name}.ts`, import.meta.url)"],
            ["a data: address", "new URL('data:text/plain;base64,QQ==', import.meta.url)"],
            ["an address on another site", "new URL('https://example.com/config/app.ts', import.meta.url)"],
            ["a URL resolved against something other than the module", "new URL('../../.env', location.href)"],
        ])("%s passes without anything being resolved", async (_label, code) =>
        {
            const { result, calls } = await transformed(code);

            expect(result).toBeNull();
            expect(calls).toEqual([]);
        });

        test("in a package's own module, or in the server's code, nothing is checked or resolved", async () =>
        {
            const code = "new URL('../../.env', import.meta.url)";
            const inPackage = await transformed(code, { moduleId: "/app/node_modules/some-package/index.js" });
            const onServer = await transformed(code, { consumer: "server" });

            expect([inPackage.result, onServer.result]).toEqual([null, null]);
            expect([...inPackage.calls, ...onServer.calls]).toEqual([]);
        });

        test("Vite calls the hook only for a module whose text holds new URL(", () =>
        {
            const codeFilter = transformOf(BrowserCodeGuardPlugin.hooks()).filter.code;

            expect(codeFilter.test("const address = new URL('./a.png', import.meta.url);")).toBe(true);
            expect(codeFilter.test("const address = new URLSearchParams(query);")).toBe(false);
        });
    });

    describe("the files the build is about to write", () =>
    {
        test("a script holding the configuration is refused, naming the build file", () =>
        {
            let refusal: unknown = null;

            try
            {
                checkBundle([chunk("assets/leak.worker-a1b2.js", ["/app/shared/resources/leak.worker.ts", "/app/config/database.ts"])]);
            }
            catch (thrown)
            {
                refusal = thrown;
            }

            expect(refusal).toBeInstanceOf(ServerFileInBrowserBuildError);
            expect((refusal as ServerFileInBrowserBuildError).filePath).toBe("config/database.ts");
            expect((refusal as ServerFileInBrowserBuildError).outputFileName).toBe("assets/leak.worker-a1b2.js");
        });

        test("an asset made from the environment file, named from the application's root as Vite names it, is refused", () =>
        {
            expect(() => checkBundle([asset("assets/.env-c3d4", [".env"])])).toThrow(ServerFileInBrowserBuildError);
        });

        test("a bundle of browser files, Vite's own modules, packages and a worker's script passes", () =>
        {
            expect(() => checkBundle([
                chunk("assets/main-a1b2.js", ["/app/shared/resources/main.ts", "\u0000vite/preload-helper.js", "/app/node_modules/vue/index.js"]),
                asset("assets/logo-e5f6.svg", ["shared/resources/logo.svg"]),
                asset("assets/ok.worker-a7b8.js", []),
            ])).not.toThrow();
        });

        test("the server's own build is not checked", () =>
        {
            expect(() => checkBundle([chunk("main.js", ["/app/config/database.ts"])], "server")).not.toThrow();
        });
    });

    describe("the plugin given to Vite's worker builds", () =>
    {
        test("is named for the guard and carries every hook, its import check still ordered ahead of Vite's own resolving", () =>
        {
            const workerPlugin = BrowserCodeGuardPlugin.forWorkers();

            expect(workerPlugin.name).toBe("voltis:worker-guard");
            expect((workerPlugin.resolveId as { readonly order: string }).order).toBe("pre");
            expect(typeof transformOf(workerPlugin).handler).toBe("function");
            expect(typeof workerPlugin.generateBundle).toBe("function");
        });
    });
});
