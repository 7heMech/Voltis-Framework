import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { ViteProject } from "@voltis/modules/View/Vite/ViteProject";

/**
 * An application has a front end when its root holds a Vite config
 * file. The commands that run Vite find its command-line script where
 * an import from the application's root would find the package, and
 * run it with the Bun running the command, never through a package
 * runner.
 *
 * The package is looked for on disk alone, never through Bun's
 * resolver: for an application with no `node_modules` folder in its
 * root or any folder above it, that resolver falls back to
 * auto-install, which finds a Vite in Bun's global cache, or downloads
 * one of its own choosing, and the application would be built with a
 * Vite it never installed.
 */

/** The lookup's own source, which a script in a process of its own imports by its absolute path. */
const VITE_PROJECT_SOURCE = new URL("../../../Vite/ViteProject.ts", import.meta.url).pathname;

describe("ViteProject", () =>
{
    SubprocessApp.installTeardown();

    let applicationRoot: string;

    beforeEach(() =>
    {
        // The real path, so a path a case expects is written as the
        // lookup writes it, since the system's temporary folder is
        // reached through a link on some platforms.
        applicationRoot = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-vite-project-")));
        mkdirSync(joinPath(applicationRoot, "node_modules"));
    });

    afterEach(() =>
    {
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    function writeFile(relativePath: string, content: string = ""): string
    {
        const absolutePath = joinPath(applicationRoot, relativePath);

        mkdirSync(dirnamePath(absolutePath), { recursive: true });
        writeFileSync(absolutePath, content, "utf-8");

        return absolutePath;
    }

    /** Install a stand-in for the `vite` package: its manifest, and its command-line script unless told not to. */
    function installVite(options: { readonly withCommandLineScript: boolean } = { withCommandLineScript: true }): string
    {
        writeFile("node_modules/vite/package.json", JSON.stringify({ name: "vite", version: "0.0.0-test" }));

        return options.withCommandLineScript ? writeFile("node_modules/vite/bin/vite.js", "// the command-line script\n") : "";
    }

    function projectOrFail(): ViteProject
    {
        const project = ViteProject.at(applicationRoot);

        if (project === null)
        {
            throw new Error("The application was expected to have a front end.");
        }

        return project;
    }

    describe("whether an application has a front end", () =>
    {
        test.each([
            "vite.config.js",
            "vite.config.mjs",
            "vite.config.ts",
            "vite.config.cjs",
            "vite.config.mts",
            "vite.config.cts",
        ])("a root holding %s has one, and names that file", (configFileName) =>
        {
            const configFile = writeFile(configFileName);

            expect(projectOrFail().configFile).toBe(configFile);
        });

        test("a root holding none has none", () =>
        {
            writeFile("vite.config.json");
            writeFile("shared/vite.config.ts");

            expect(ViteProject.at(applicationRoot)).toBeNull();
        });

        test("with two config files, the one Vite itself reads first is named", () =>
        {
            writeFile("vite.config.ts");
            const javascriptConfig = writeFile("vite.config.js");

            expect(projectOrFail().configFile).toBe(javascriptConfig);
        });
    });

    describe("the command lines", () =>
    {
        beforeEach(() =>
        {
            writeFile("vite.config.ts");
        });

        test("a minified build runs Vite's script with this Bun and the build command alone, since Vite minifies by default", () =>
        {
            const commandLineScript = installVite();

            expect(projectOrFail().buildCommandLine({ minify: true })).toEqual([process.execPath, commandLineScript, "build"]);
        });

        test("an unminified build tells Vite not to minify", () =>
        {
            const commandLineScript = installVite();

            expect(projectOrFail().buildCommandLine({ minify: false })).toEqual([process.execPath, commandLineScript, "build", "--minify", "false"]);
        });

        test("the development server is told not to clear the terminal, and is given a port only when one is asked for", () =>
        {
            const commandLineScript = installVite();
            const project = projectOrFail();

            expect(project.developmentCommandLine(null)).toEqual([process.execPath, commandLineScript, "--clearScreen", "false"]);
            expect(project.developmentCommandLine(5_183)).toEqual([process.execPath, commandLineScript, "--clearScreen", "false", "--port", "5183"]);
        });

        test("with no vite installed there is no command line to run", () =>
        {
            const project = projectOrFail();

            expect(project.buildCommandLine({ minify: true })).toBeNull();
            expect(project.developmentCommandLine(null)).toBeNull();
        });

        test("a vite package with no command-line script gives no command line either", () =>
        {
            installVite({ withCommandLineScript: false });

            expect(projectOrFail().buildCommandLine({ minify: true })).toBeNull();
        });

        test("vite installed in a folder above the application's root is found, as an import would find it", () =>
        {
            const workspaceRoot = applicationRoot;

            applicationRoot = joinPath(workspaceRoot, "apps", "shop");
            mkdirSync(applicationRoot, { recursive: true });
            writeFile("vite.config.ts");

            const commandLineScript = joinPath(workspaceRoot, "node_modules/vite/bin/vite.js");

            mkdirSync(dirnamePath(commandLineScript), { recursive: true });
            writeFileSync(joinPath(workspaceRoot, "node_modules/vite/package.json"), JSON.stringify({ name: "vite", version: "0.0.0-test" }), "utf-8");
            writeFileSync(commandLineScript, "", "utf-8");

            try
            {
                expect(projectOrFail().buildCommandLine({ minify: true })).toEqual([process.execPath, commandLineScript, "build"]);
            }
            finally
            {
                applicationRoot = workspaceRoot;
            }
        });
    });

    describe("where vite is found", () =>
    {
        beforeEach(() =>
        {
            writeFile("vite.config.ts");
        });

        /** Install a stand-in vite in the `node_modules` of `folder`, its command-line script included unless told not to. */
        function installViteIn(folder: string, options: { readonly withManifest?: boolean; readonly withCommandLineScript?: boolean } = {}): string
        {
            const packageFolder = joinPath(folder, "node_modules", "vite");
            const commandLineScript = joinPath(packageFolder, "bin", "vite.js");

            mkdirSync(dirnamePath(commandLineScript), { recursive: true });

            if (options.withManifest !== false)
            {
                writeFileSync(joinPath(packageFolder, "package.json"), JSON.stringify({ name: "vite", version: "0.0.0-test" }), "utf-8");
            }

            if (options.withCommandLineScript !== false)
            {
                writeFileSync(commandLineScript, "", "utf-8");
            }

            return commandLineScript;
        }

        /** Make the application's root a folder below `applicationRoot`, as an app in a workspace is, and return the workspace's root. */
        function nestApplicationInWorkspace(): string
        {
            const workspaceRoot = applicationRoot;

            applicationRoot = joinPath(workspaceRoot, "apps", "shop");
            mkdirSync(applicationRoot, { recursive: true });
            writeFile("vite.config.ts");

            return workspaceRoot;
        }

        test("the lookup never asks Bun's resolver, which falls back to auto-install", () =>
        {
            installViteIn(applicationRoot);

            const resolverSpy = spyOn(Bun, "resolveSync");

            try
            {
                const project = projectOrFail();

                project.buildCommandLine({ minify: true });
                project.developmentCommandLine(null);
                rmSync(joinPath(applicationRoot, "node_modules"), { recursive: true, force: true });
                project.buildCommandLine({ minify: true });

                expect(resolverSpy).not.toHaveBeenCalled();
            }
            finally
            {
                resolverSpy.mockRestore();
            }
        });

        test("in a plain Bun process, where auto-install is on, an application with no node_modules folder above it has no vite", async () =>
        {
            // The test runner turns auto-install off, so the lookup is run
            // as `voltis build` runs it: in a process of its own, with the
            // home folder that holds Bun's global cache.
            rmSync(joinPath(applicationRoot, "node_modules"), { recursive: true, force: true });
            writeFile("main.ts", [
                `import { ViteProject } from ${JSON.stringify(VITE_PROJECT_SOURCE)};`,
                "const project = ViteProject.at(process.argv.at(-1) ?? \"\");",
                "if (project === null) { throw new Error(\"The application was expected to have a front end.\"); }",
                "console.log(JSON.stringify({ build: project.buildCommandLine({ minify: true }), development: project.developmentCommandLine(null) }));",
                "",
            ].join("\n"));

            const run = await SubprocessApp.runToExit(applicationRoot, { arguments: [applicationRoot] });

            run.expectExitCode(0);
            expect(JSON.parse(run.standardOutput.trim())).toEqual({ build: null, development: null });
        }, 30_000);

        test("a node_modules folder with no vite passes the search on to the folders above, as an import does", () =>
        {
            const workspaceRoot = nestApplicationInWorkspace();
            const commandLineScript = installViteIn(workspaceRoot);

            mkdirSync(joinPath(applicationRoot, "node_modules"));

            try
            {
                expect(projectOrFail().buildCommandLine({ minify: true })).toEqual([process.execPath, commandLineScript, "build"]);
            }
            finally
            {
                applicationRoot = workspaceRoot;
            }
        });

        test("a vite folder with no package.json is not the package, and is passed over for the one above", () =>
        {
            const workspaceRoot = nestApplicationInWorkspace();
            const commandLineScript = installViteIn(workspaceRoot);

            installViteIn(applicationRoot, { withManifest: false });

            try
            {
                expect(projectOrFail().buildCommandLine({ minify: true })).toEqual([process.execPath, commandLineScript, "build"]);
            }
            finally
            {
                applicationRoot = workspaceRoot;
            }
        });

        test("the nearest vite wins over one further up", () =>
        {
            const workspaceRoot = nestApplicationInWorkspace();

            installViteIn(workspaceRoot);

            const nearestScript = installViteIn(applicationRoot);

            try
            {
                expect(projectOrFail().buildCommandLine({ minify: true })).toEqual([process.execPath, nearestScript, "build"]);
            }
            finally
            {
                applicationRoot = workspaceRoot;
            }
        });

        test("the nearest vite with no command-line script gives no command line, and one further up is not used in its place", () =>
        {
            const workspaceRoot = nestApplicationInWorkspace();

            installViteIn(workspaceRoot);
            installViteIn(applicationRoot, { withCommandLineScript: false });

            try
            {
                expect(projectOrFail().buildCommandLine({ minify: true })).toBeNull();
            }
            finally
            {
                applicationRoot = workspaceRoot;
            }
        });

        test("a vite reached through a link, as an isolated install lays its packages out, is found through the link", () =>
        {
            // The package itself sits in a store folder, and node_modules
            // holds only a link to it.
            const storedPackage = joinPath(applicationRoot, "node_modules", ".store", "vite@0.0.0-test");

            mkdirSync(joinPath(storedPackage, "bin"), { recursive: true });
            writeFileSync(joinPath(storedPackage, "package.json"), JSON.stringify({ name: "vite", version: "0.0.0-test" }), "utf-8");
            writeFileSync(joinPath(storedPackage, "bin", "vite.js"), "", "utf-8");
            symlinkSync(storedPackage, joinPath(applicationRoot, "node_modules", "vite"), "dir");

            expect(projectOrFail().buildCommandLine({ minify: true })).toEqual([
                process.execPath,
                joinPath(applicationRoot, "node_modules", "vite", "bin", "vite.js"),
                "build",
            ]);
        });
    });

    test("the advice a command gives when vite is not installed ends the sentence that names the config file", () =>
    {
        expect(ViteProject.NOT_INSTALLED_ADVICE).toBe(
            "but `vite` is not installed. Add it to the application's development dependencies and install them."
        );
    });
});
