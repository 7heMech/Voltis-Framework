import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { FixtureComposer } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";

/**
 * Unit coverage of the shared fixture composer: the copy-then-override
 * mechanics, the generated tsconfig that resolves `@voltis/*` inside a
 * composed root, and the fail-loud guards. Runs against a fixtures root
 * built in a temp directory, so the suite owns every input tree it composes
 * from — the feature tier's binding has its own pin test beside it under
 * `tests/Feature/Support/`.
 */

// A base file that carries `@voltis/` in a comment, a string literal, AND a
// real import specifier. The composer must copy it byte-for-byte: with the
// generated tsconfig doing the resolving, nothing may edit file contents —
// a rewrite that touched the comment or the literal would corrupt fixture
// behaviour silently.
const BASE_FILE_WITH_ALIAS_TOKENS = `// Defaults live in \`@voltis/modules/Testing/Internal\` — a comment, not an import.
import { Result } from "@voltis/modules/Utilities/Result/Result";

export const echoedSpecifierText: string = "@voltis/modules/left/alone";
export const probeResult = Result.ok("resolved-through-generated-tsconfig");
`;

let temporaryFixturesRootPath: string;
let composer: FixtureComposer;

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

async function writeMiniBaseFixture(): Promise<void>
{
    await writeFixtureFile(
        joinPath(temporaryFixturesRootPath, "mini-base", "config", "app.ts"),
        "export const appConfig = { port: 0 };\n"
    );
    await writeFixtureFile(
        joinPath(temporaryFixturesRootPath, "mini-base", "modules", "Hello", "HelloModule.ts"),
        BASE_FILE_WITH_ALIAS_TOKENS
    );
}

describe("FixtureComposer", () => {
    beforeEach(async () => {
        temporaryFixturesRootPath = await mkdtemp(joinPath(tmpdir(), "voltis-fixture-composer-test-"));
        composer = new FixtureComposer({
            fixturesRootPath: temporaryFixturesRootPath,
            temporaryDirectoryPrefix: "voltis-fixture-composer-composed-",
        });

        await writeMiniBaseFixture();
    });

    afterEach(async () => {
        await FixtureComposer.removeAll();
        await rm(temporaryFixturesRootPath, { recursive: true, force: true });
    });

    describe("composing", () => {
        test("copies the base fixture tree into a fresh temp root, nested directories included", async () => {
            const composedRoot = await composer.compose("mini-base");

            expect(composedRoot).not.toBe(joinPath(temporaryFixturesRootPath, "mini-base"));
            expect(await readFile(joinPath(composedRoot, "config", "app.ts"), "utf-8"))
                .toBe("export const appConfig = { port: 0 };\n");
            expect(existsSync(joinPath(composedRoot, "modules", "Hello", "HelloModule.ts"))).toBe(true);
        });

        test("two compositions of the same base land on distinct roots, so Bun's per-path module cache never freezes one composition's config into the next", async () => {
            const firstComposedRoot = await composer.compose("mini-base");
            const secondComposedRoot = await composer.compose("mini-base");

            expect(firstComposedRoot).not.toBe(secondComposedRoot);
        });

        test("copies every file byte-for-byte — `@voltis/` in comments and string literals survives composition unchanged", async () => {
            const composedRoot = await composer.compose("mini-base");

            const composedContents = await readFile(
                joinPath(composedRoot, "modules", "Hello", "HelloModule.ts"),
                "utf-8"
            );

            expect(composedContents).toBe(BASE_FILE_WITH_ALIAS_TOKENS);
        });
    });

    describe("generated tsconfig", () => {
        test("writes a tsconfig.json into the composed root mapping @voltis/* to the framework src directory", async () => {
            const composedRoot = await composer.compose("mini-base");

            const generatedTsconfig = await Bun.file(joinPath(composedRoot, "tsconfig.json")).json();
            const aliasTargets = generatedTsconfig.compilerOptions.paths["@voltis/*"];

            expect(generatedTsconfig.compilerOptions.baseUrl).toBe(".");
            expect(aliasTargets).toHaveLength(1);

            // The mapping must point at the real framework source tree — a
            // wrong root would leave every `@voltis/*` import in a composed
            // app unresolvable.
            const mappedSourceRoot = (aliasTargets[0] as string).slice(0, -"/*".length);
            expect(existsSync(joinPath(mappedSourceRoot, "modules", "System", "main.ts"))).toBe(true);
        });

        test("a real @voltis import inside a composed root resolves through the generated tsconfig, while the file on disk keeps its alias specifier", async () => {
            const composedRoot = await composer.compose("mini-base");
            const composedModulePath = joinPath(composedRoot, "modules", "Hello", "HelloModule.ts");

            const composedModule = await import(composedModulePath);

            expect(composedModule.probeResult.ok).toBe(true);
            expect(composedModule.probeResult.unwrap()).toBe("resolved-through-generated-tsconfig");
            // Resolution came from the tsconfig, not from rewriting the
            // specifier into an absolute path.
            expect(await readFile(composedModulePath, "utf-8")).toContain(
                `from "@voltis/modules/Utilities/Result/Result"`
            );
        });
    });

    describe("overrides", () => {
        test("a copyFrom override replaces the base file with the override file's exact contents", async () => {
            const overrideSourcePath = joinPath(temporaryFixturesRootPath, "overrides", "app-overridden.ts");
            await writeFixtureFile(overrideSourcePath, "export const appConfig = { port: 8080 };\n");

            const composedRoot = await composer.compose("mini-base", {
                "config/app.ts": { copyFrom: overrideSourcePath },
            });

            expect(await readFile(joinPath(composedRoot, "config", "app.ts"), "utf-8"))
                .toBe("export const appConfig = { port: 8080 };\n");
        });

        test("an inlineSource override can add a new file in a directory the base fixture does not have", async () => {
            const composedRoot = await composer.compose("mini-base", {
                "modules/Extra/ExtraModule.ts": { inlineSource: "export const extra = true;\n" },
            });

            expect(await readFile(joinPath(composedRoot, "modules", "Extra", "ExtraModule.ts"), "utf-8"))
                .toBe("export const extra = true;\n");
        });
    });

    describe("fail-loud guards", () => {
        test("composing from a missing base fixture fails naming the fixture and the resolved path — not with a bare filesystem error", async () => {
            await expect(composer.compose("no-such-fixture")).rejects.toThrow(
                `Cannot compose from base fixture "no-such-fixture"`
            );
        });

        test("an override targeting tsconfig.json is rejected — the composer owns module resolution in the composed root", async () => {
            await expect(
                composer.compose("mini-base", {
                    "tsconfig.json": { inlineSource: "{}" },
                })
            ).rejects.toThrow(`An override may not target "tsconfig.json"`);
        });

        test("a base fixture carrying its own tsconfig.json is rejected rather than silently overwritten", async () => {
            await writeFixtureFile(
                joinPath(temporaryFixturesRootPath, "base-with-tsconfig", "tsconfig.json"),
                "{}"
            );

            await expect(composer.compose("base-with-tsconfig")).rejects.toThrow(
                `Base fixture "base-with-tsconfig" carries its own "tsconfig.json"`
            );
        });
    });

    describe("cleanup", () => {
        test("removeAll removes every composed root, and a second call is a safe no-op", async () => {
            const firstComposedRoot = await composer.compose("mini-base");
            const secondComposedRoot = await composer.compose("mini-base");

            await FixtureComposer.removeAll();

            expect(existsSync(firstComposedRoot)).toBe(false);
            expect(existsSync(secondComposedRoot)).toBe(false);

            await FixtureComposer.removeAll();
        });
    });
});
