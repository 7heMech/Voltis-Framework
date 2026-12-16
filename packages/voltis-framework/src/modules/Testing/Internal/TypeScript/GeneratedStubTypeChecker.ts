import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

/**
 * The named outcome of one type-check run. `diagnostics` carries tsc's own
 * output verbatim so a failing suite shows the real compiler errors, not a
 * bare boolean.
 */
export type StubTypeCheckResult =
    | { readonly outcome: "clean" }
    | { readonly outcome: "failed"; readonly diagnostics: string };

/**
 * Compiles generator-rendered stub sources with the REAL TypeScript
 * compiler, against the REAL framework surface, under the userland
 * compiler settings — the check a parse (`Bun.Transpiler`) cannot give.
 * Parse checks accept a stub whose types are broken (`object` no longer
 * satisfying a slot's `ServiceType extends {}`, a lifetime marker that
 * stopped inferring its literal, a dropped import), so every "the file
 * compiles immediately after generation" guarantee a stub's header makes
 * must be pinned here.
 *
 * How the temporary project is assembled:
 *
 *   - The stub sources are written, at their app-relative paths, into a
 *     fresh temp directory shaped as a minimal userland project.
 *   - `voltis/<subpath>` aliases are derived from the framework
 *     package.json's OWN `exports` map at check time, so the alias set can
 *     never drift from what a real app resolves. The internal `#voltis/*`
 *     imports those entry points pull in get no alias: the framework's
 *     files are read where they sit, and resolve them through the
 *     framework package.json's `imports`, as they do in an installed app.
 *   - Compiler options mirror the userland template
 *     (`packages/create-voltis/template/tsconfig.json`): the stub must
 *     compile under the settings a freshly scaffolded app actually uses.
 *     Resolution differs by necessity — the `voltis/*` aliases stand in
 *     for the app's `node_modules`. The template's own
 *     aliases (`@app/*` … `@bootstrap/*`) are read from its tsconfig at
 *     check time and resolve inside the temp project, so a stub that
 *     imports the app's shared bases or another generated file compiles
 *     against those files when the caller passes them in beside it. One
 *     checking deviation: `skipLibCheck` is enabled — declaration files
 *     of ambient dependencies are not what a stub check verifies, and
 *     checking them roughly doubles the run.
 *
 * Two more kinds of check use the same project:
 *
 *   - `check(files, { compilerOptions })` lays the given options over the
 *     template's, for a stub whose behaviour depends on one (a type that
 *     must hold with `exactOptionalPropertyTypes` both off and on).
 *   - `checkFrontEnd(files)` checks the files as an app's front-end
 *     type-check does, under the template's `tsconfig.resources.json`:
 *     its DOM library, Vite's client types, and its `voltis` and
 *     `voltis/*` paths, which send every framework import but the ones a
 *     browser may make to a file that is not a module. Its paths under
 *     `./node_modules/voltis/` are rewritten to the framework's own root,
 *     and the project is given the framework's `node_modules`, where
 *     Vite's types are. `.vue` files are not checked: tsc cannot read
 *     them.
 *
 * A run invokes `tsc --noEmit` once over ALL provided stubs, so a suite
 * checking several stub families pays for a single compiler start-up.
 * Real-compiler wall clock puts any consuming case behind the
 * `VOLTIS_TEST_SLOW` gate (see the slow-tests rule); this helper is the
 * reusable core, so future stub families add sources, not machinery.
 */
export class GeneratedStubTypeChecker
{
    public static readonly displayName: string = "GeneratedStubTypeChecker";

    /**
     * Type-check the given stub sources (keyed by app-relative path, e.g.
     * `modules/Billing/Interface/Facades/Cart.ts`) in one compiler run.
     * Every file a stub imports through an app alias is passed the same
     * way (a shared base, a generated table declaration). The temp
     * project is removed before returning, pass or fail — the
     * diagnostics text carries everything a failure needs.
     */
    public async check(
        stubFilesByRelativePath: Record<string, string>,
        options: { readonly compilerOptions?: Readonly<Record<string, unknown>> } = {}
    ): Promise<StubTypeCheckResult>
    {
        const projectPath = await mkdtemp(joinPath(tmpdir(), "voltis-stub-typecheck-"));

        try
        {
            await this.writeStubFiles(projectPath, stubFilesByRelativePath);
            await this.writeProjectTsconfig(projectPath, options.compilerOptions ?? {});

            return await this.runTypeScriptCompiler(projectPath);
        }
        finally
        {
            await rm(projectPath, { recursive: true, force: true });
        }
    }

    /**
     * Type-check the given files, keyed by app-relative path, as an app's
     * front-end type-check does: only files under a `resources/` folder,
     * and `vite.config.ts`, are in that program.
     */
    public async checkFrontEnd(stubFilesByRelativePath: Record<string, string>): Promise<StubTypeCheckResult>
    {
        const projectPath = await mkdtemp(joinPath(tmpdir(), "voltis-front-end-typecheck-"));

        try
        {
            await this.writeStubFiles(projectPath, stubFilesByRelativePath);
            await this.writeFrontEndTsconfig(projectPath);

            return await this.runTypeScriptCompiler(projectPath);
        }
        finally
        {
            await rm(projectPath, { recursive: true, force: true });
        }
    }

    private async writeStubFiles(
        projectPath: string,
        stubFilesByRelativePath: Record<string, string>
    ): Promise<void>
    {
        for (const [relativePath, stubSource] of Object.entries(stubFilesByRelativePath))
        {
            const absolutePath = joinPath(projectPath, relativePath);

            await mkdir(dirnamePath(absolutePath), { recursive: true });
            await writeFile(absolutePath, stubSource, "utf-8");
        }
    }

    private async writeProjectTsconfig(
        projectPath: string,
        compilerOptionOverrides: Readonly<Record<string, unknown>>
    ): Promise<void>
    {
        const frameworkRootPath = this.resolveFrameworkRootPath();

        const projectTsconfig = {
            compilerOptions: {
                // The template pins the ESNext lib: without it the default
                // DOM lib loads, and its Request/Body types clash with Bun's
                // in the framework's Http sources that voltis/http and
                // voltis/database pull in.
                lib: ["ESNext"],
                target: "esnext",
                module: "esnext",
                moduleResolution: "bundler",
                strict: true,
                noImplicitOverride: true,
                noEmit: true,
                skipLibCheck: true,
                types: ["bun"],
                // The temp project sits outside any node_modules tree, so
                // the type root is pinned to the framework package's own —
                // the same @types/bun the framework typecheck resolves.
                typeRoots: [joinPath(frameworkRootPath, "node_modules", "@types")],
                paths: {
                    ...await this.buildVoltisAliasPaths(frameworkRootPath),
                    ...await this.readTemplateAliasPaths(frameworkRootPath),
                },
                ...compilerOptionOverrides,
            },
            include: ["**/*.ts"],
        };

        await writeFile(
            joinPath(projectPath, "tsconfig.json"),
            JSON.stringify(projectTsconfig, null, 4),
            "utf-8"
        );
    }

    /**
     * The template's `tsconfig.resources.json`, with each path under
     * `./node_modules/voltis/` pointed at the framework's own root, and a
     * link to the framework's `node_modules` beside it, where Vite's
     * client types are found.
     */
    private async writeFrontEndTsconfig(projectPath: string): Promise<void>
    {
        const frameworkRootPath = this.resolveFrameworkRootPath();
        const templateResourcesTsconfigPath = joinPath(
            frameworkRootPath, "..", "create-voltis", "template", "tsconfig.resources.json"
        );
        const templateResourcesTsconfig = this.readTsconfig(templateResourcesTsconfigPath) as {
            readonly compilerOptions: Record<string, unknown> & { readonly paths: Record<string, string[]> };
            readonly include: readonly string[];
        };
        const installedFrameworkPrefix = "./node_modules/voltis/";
        const rewrittenPaths: Record<string, string[]> = {};

        for (const [alias, targets] of Object.entries(templateResourcesTsconfig.compilerOptions.paths))
        {
            rewrittenPaths[alias] = targets.map((target) => target.startsWith(installedFrameworkPrefix)
                ? joinPath(frameworkRootPath, target.slice(installedFrameworkPrefix.length))
                : target);
        }

        await symlink(joinPath(frameworkRootPath, "node_modules"), joinPath(projectPath, "node_modules"), "dir");
        await writeFile(
            joinPath(projectPath, "tsconfig.json"),
            JSON.stringify({
                compilerOptions: { ...templateResourcesTsconfig.compilerOptions, paths: rewrittenPaths },
                include: templateResourcesTsconfig.include,
            }, null, 4),
            "utf-8"
        );
    }

    /**
     * Derive the `voltis` / `voltis/<subpath>` path aliases from the
     * framework package.json's `exports` map, resolved to absolute file
     * paths — one source of truth, so a new public entry point becomes
     * checkable here without touching this class.
     */
    private async buildVoltisAliasPaths(frameworkRootPath: string): Promise<Record<string, string[]>>
    {
        const packageManifest = await Bun.file(joinPath(frameworkRootPath, "package.json")).json() as {
            readonly exports: Record<string, string>;
        };

        const aliasPaths: Record<string, string[]> = {};

        for (const [exportSubpath, relativeTarget] of Object.entries(packageManifest.exports))
        {
            const aliasName = exportSubpath === "." ? "voltis" : joinPath("voltis", exportSubpath);
            aliasPaths[aliasName] = [joinPath(frameworkRootPath, relativeTarget)];
        }

        return aliasPaths;
    }

    /**
     * The template's own path aliases, as its tsconfig declares them —
     * relative to the project root, which is where the temp tsconfig is
     * written, so `@shared/*` reaches the project's own `shared/`.
     */
    private async readTemplateAliasPaths(frameworkRootPath: string): Promise<Record<string, string[]>>
    {
        const templateTsconfigPath = joinPath(frameworkRootPath, "..", "create-voltis", "template", "tsconfig.json");
        const templateTsconfig = this.readTsconfig(templateTsconfigPath) as {
            readonly compilerOptions: { readonly paths: Record<string, string[]> };
        };

        return templateTsconfig.compilerOptions.paths;
    }

    /**
     * A tsconfig file's content. A tsconfig may hold comments, which a
     * plain JSON read refuses, so it is read as the compiler reads it.
     */
    private readTsconfig(tsconfigPath: string): unknown
    {
        const readResult = ts.readConfigFile(tsconfigPath, ts.sys.readFile);

        if (readResult.error !== undefined)
        {
            throw new Error(`${tsconfigPath} could not be read as a tsconfig.`);
        }

        return readResult.config as unknown;
    }

    private async runTypeScriptCompiler(projectPath: string): Promise<StubTypeCheckResult>
    {
        const compilerProcess = Bun.spawn(
            ["bunx", "tsc", "--noEmit", "--pretty", "false", "-p", projectPath],
            {
                cwd: this.resolveFrameworkRootPath(),
                stdout: "pipe",
                stderr: "pipe",
            }
        );

        const [exitCode, compilerStdout, compilerStderr] = await Promise.all([
            compilerProcess.exited,
            new Response(compilerProcess.stdout).text(),
            new Response(compilerProcess.stderr).text(),
        ]);

        if (exitCode === 0)
        {
            return { outcome: "clean" };
        }

        return { outcome: "failed", diagnostics: `${compilerStdout}${compilerStderr}`.trim() };
    }

    private resolveFrameworkRootPath(): string
    {
        // This file sits at src/modules/Testing/Internal/TypeScript/, five
        // levels below the framework package root.
        return fileURLToPath(new URL("../../../../../", import.meta.url));
    }
}
