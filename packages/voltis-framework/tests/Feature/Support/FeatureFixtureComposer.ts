import { Glob } from "bun";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * One file to overwrite on top of the base fixture. Prefer `{ copyFrom }`:
 * a real `.ts` file is type-checked, syntax-highlighted, refactorable, and
 * greppable, where inline source is none of those. Inline source earns its
 * place only when the file's contents are GENERATED — a validation matrix
 * whose value under test differs per case, where committing a file per
 * permutation would be worse than the duplication it replaced.
 */
export type FeatureFixtureOverride =
    | { readonly copyFrom: string }
    | { readonly inlineSource: string };

/**
 * The files to overwrite on top of the base fixture, keyed by their path
 * relative to the app root (e.g. `"config/app.ts"`), so a scenario states
 * only what makes it different.
 */
export type FeatureFixtureOverrides = Readonly<Record<string, FeatureFixtureOverride>>;

/**
 * Composes a bootable app fixture at runtime: copy a committed base fixture
 * into a fresh temp directory, then overwrite only the files a scenario
 * actually varies.
 *
 * Why this exists: a bootable app needs all eight required `config/*.ts`
 * files, so a committed folder per scenario duplicates seven or eight
 * identical files to vary one value. Scenarios that differ by a single
 * config block are the overwhelming majority, and the duplication buries
 * the one line that matters.
 *
 * A composed fixture also fixes a subtler problem. Bun caches a dynamically
 * imported module per ABSOLUTE PATH, so the first boot of a committed
 * fixture directory freezes any `env()`-derived value in its config for the
 * rest of the test process — which is why committed scenarios must hardcode
 * literals and cannot be re-parameterised per test. Each composed fixture
 * lands on a unique temp path, so its config is imported fresh every time
 * and env-driven values behave as they would in a real app.
 *
 * Committed fixtures remain the right choice when the scenario IS the tree —
 * a mock app whose modules, routes, and structure are the thing under test,
 * where browsable version-controlled files are clearer than runtime writes.
 * Reach for a composed fixture when a scenario is "the base app, but with
 * this one value different".
 *
 *     const applicationRoot = await FeatureFixtureComposer.compose("minimal-app", {
 *         "config/app.ts": { copyFrom: overridePath("app-drain-exceeds-timeout.ts") },
 *     });
 *
 *     const featureApp = await FeatureApp.boot(applicationRoot);
 *
 * Override files are real, type-checked `.ts` files committed beside the
 * fixtures — one per scenario, not one app per scenario. Reach for
 * `{ inlineSource }` only for generated content (see
 * {@link FeatureFixtureOverride}).
 *
 * Cleanup is automatic: `FeatureTestHarness.installIsolation()` removes every
 * composed directory after each test.
 */
export class FeatureFixtureComposer
{
    public static readonly displayName: string = "FeatureFixtureComposer";

    private static readonly composedRoots: string[] = [];

    /**
     * Copy `baseFixtureName` into a fresh temp directory, apply the
     * overrides, and return the absolute path of the composed app — ready to
     * hand to `FeatureApp.boot(...)` / `FeatureApp.serve(...)`.
     */
    public static async compose(
        baseFixtureName: string,
        overrides: FeatureFixtureOverrides = {}
    ): Promise<string>
    {
        const composedRoot = await mkdtemp(joinPath(tmpdir(), "voltis-feature-fixture-"));
        FeatureFixtureComposer.composedRoots.push(composedRoot);

        await cp(FeatureFixtureComposer.committedFixturePath(baseFixtureName), composedRoot, { recursive: true });
        await FeatureFixtureComposer.resolveFrameworkAliases(composedRoot);

        for (const [relativePath, override] of Object.entries(overrides))
        {
            const absolutePath = joinPath(composedRoot, relativePath);
            const contents = "copyFrom" in override
                ? await readFile(override.copyFrom, "utf-8")
                : override.inlineSource;

            await mkdir(dirnamePath(absolutePath), { recursive: true });
            await writeFile(absolutePath, FeatureFixtureComposer.withResolvedAliases(contents), "utf-8");
        }

        return composedRoot;
    }

    /**
     * Remove every directory composed so far. Called by the feature
     * harness's per-test isolation; a composed fixture never outlives the
     * test that asked for it.
     */
    public static async removeAll(): Promise<void>
    {
        const rootsToRemove = [...FeatureFixtureComposer.composedRoots];
        FeatureFixtureComposer.composedRoots.length = 0;

        await Promise.all(
            rootsToRemove.map((composedRoot) => rm(composedRoot, { recursive: true, force: true }))
        );
    }

    private static committedFixturePath(fixtureName: string): string
    {
        return fileURLToPath(new URL(`../fixtures/${fixtureName}`, import.meta.url));
    }

    /**
     * Rewrite every `@voltis/*` specifier in the composed app to an absolute
     * path. The alias is a tsconfig `paths` mapping, which resolves only for
     * files inside the package — a composed app lives in a temp directory, so
     * its imports would otherwise fail to resolve. Committed fixtures can use
     * the alias freely because they sit under the package; this keeps them
     * usable as composition bases without either copy having to know.
     */
    private static async resolveFrameworkAliases(composedRoot: string): Promise<void>
    {
        const typeScriptFiles = new Glob("**/*.ts");

        for await (const relativePath of typeScriptFiles.scan({ cwd: composedRoot }))
        {
            const absolutePath = joinPath(composedRoot, relativePath);
            const contents = await readFile(absolutePath, "utf-8");
            const rewritten = FeatureFixtureComposer.withResolvedAliases(contents);

            if (rewritten !== contents)
            {
                await writeFile(absolutePath, rewritten, "utf-8");
            }
        }
    }

    private static withResolvedAliases(contents: string): string
    {
        return contents.replaceAll("@voltis/", `${FeatureFixtureComposer.frameworkSourceRoot()}/`);
    }

    private static frameworkSourceRoot(): string
    {
        // tsconfig maps `@voltis/*` to `./src/*`, relative to the package
        // root — three levels up from this file (tests/Feature/Support/).
        return fileURLToPath(new URL("../../../src", import.meta.url));
    }
}
