import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join as joinPath, resolve as resolvePath } from "node:path";

import ts from "typescript";

import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";
import { TypeScriptLanguageServerClient } from "@voltis/modules/Testing/Internal/TypeScript/TypeScriptLanguageServerClient";

/**
 * An application has two type-checks: the server's, which leaves the
 * browser's code out, and the front end's, with the DOM's types and
 * the `voltis` paths that refuse server code. The root `tsconfig.json`
 * checks no files itself and names the two, so an editor gives each
 * file the settings of the check that holds it, which is what a browser
 * file needs to see its refusals and a server file to see Bun's types.
 * The template and the example app ship the same layout.
 */
const slowTest = test.skipIf(slowTestsEnabled() === false);

const REPOSITORY_ROOT = resolvePath(new URL("../../../../../../../", import.meta.url).pathname);

const SHIPPED_APPLICATIONS = [
    ["the template", joinPath(REPOSITORY_ROOT, "packages/create-voltis/template")],
    ["the example app", joinPath(REPOSITORY_ROOT, "apps/example-app")],
] as const;

type ShippedTsconfig = {
    readonly files?: readonly string[];
    readonly include?: readonly string[];
    readonly exclude?: readonly string[];
    readonly extends?: string;
    readonly references?: readonly { readonly path: string }[];
};

function readTsconfig(tsconfigPath: string): ShippedTsconfig
{
    const readResult = ts.readConfigFile(tsconfigPath, ts.sys.readFile);

    if (readResult.error !== undefined)
    {
        throw new Error(`${tsconfigPath} could not be read as a tsconfig.`);
    }

    return readResult.config as ShippedTsconfig;
}

describe.each(SHIPPED_APPLICATIONS)("the tsconfig layout of %s", (_label, applicationRoot) =>
{
    test("tsconfig.json checks no files itself and names exactly the server's and the front end's checks, which both exist", () =>
    {
        const rootConfig = readTsconfig(joinPath(applicationRoot, "tsconfig.json"));

        expect(rootConfig.files).toEqual([]);
        expect(rootConfig.include).toBeUndefined();
        expect(rootConfig.references?.map((reference) => reference.path)).toEqual(["./tsconfig.server.json", "./tsconfig.resources.json"]);
        expect(existsSync(joinPath(applicationRoot, "tsconfig.server.json"))).toBe(true);
        expect(existsSync(joinPath(applicationRoot, "tsconfig.resources.json"))).toBe(true);
    });

    test("the server's check extends tsconfig.json and leaves out every file the front end's check holds", () =>
    {
        const serverConfig = readTsconfig(joinPath(applicationRoot, "tsconfig.server.json"));
        const resourcesConfig = readTsconfig(joinPath(applicationRoot, "tsconfig.resources.json"));

        expect(serverConfig.extends).toBe("./tsconfig.json");
        expect(serverConfig.include).toEqual(["**/*"]);
        expect(resourcesConfig.include).toEqual(["modules/*/resources/**/*", "shared/resources/**/*", "vite.config.ts"]);
        expect(serverConfig.exclude).toEqual(expect.arrayContaining(["modules/*/resources", "shared/resources", "vite.config.ts"]));
    });
});

describe("what an editor gives each file", () =>
{
    let client: TypeScriptLanguageServerClient | null = null;

    afterEach(async () =>
    {
        await client?.stop();
        client = null;
    });

    slowTest.each(SHIPPED_APPLICATIONS)("in %s, a browser file is given the front end's check and a server file the server's", async (_label, applicationRoot) =>
    {
        client = TypeScriptLanguageServerClient.start(applicationRoot);

        expect(await client.configFileFor(joinPath(applicationRoot, "shared/resources/main.ts"))).toBe(joinPath(applicationRoot, "tsconfig.resources.json"));
        expect(await client.configFileFor(joinPath(applicationRoot, "main.ts"))).toBe(joinPath(applicationRoot, "tsconfig.server.json"));
        expect(await client.configFileFor(joinPath(applicationRoot, "vite.config.ts"))).toBe(joinPath(applicationRoot, "tsconfig.resources.json"));
    }, 60_000);
});
