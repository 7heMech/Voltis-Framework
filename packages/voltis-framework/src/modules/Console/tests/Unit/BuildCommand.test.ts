import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { BuildCommand } from "#voltis/modules/Console/Commands/BuildCommand";
import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { CommandTestRunner } from "#voltis/modules/Testing/Internal/Console/CommandTestRunner";
import type { CommandRunOutcome } from "#voltis/modules/Testing/Internal/Console/CommandTestRunner";

/**
 * `voltis build` builds the front end first, for an application whose
 * root holds a Vite config file, and the backend only once that build
 * has succeeded. A failed front-end build ends the command before
 * anything of the backend is compiled. Every path and command line it
 * prints is text from outside the process, so each is sanitised.
 *
 * Vite here is a stand-in installed in the application's
 * `node_modules`: a script that records the arguments it was run with,
 * where it was run, and exits with the code a case gives it. The
 * backend's build is stopped as it starts, since what follows it is
 * the bundler's work and not the front end's.
 *
 * The last cases are about the command line the bundler is given. With
 * `--compile` it writes one executable, which still loads the
 * application's config files from disk as it boots, and an executable
 * built without the two flags these cases pin cannot resolve what those
 * files import. There the bundler is a stand-in too: the command line
 * is recorded and nothing is built.
 */

/** The stand-in for Vite's command-line script: it records its arguments in the folder it runs in, and exits as told. */
const STAND_IN_VITE_SCRIPT = [
    "import { existsSync, readFileSync, writeFileSync } from \"node:fs\";",
    "writeFileSync(\"vite-ran-with.json\", JSON.stringify(process.argv.slice(2)));",
    "process.exit(existsSync(\"vite-exit-code\") ? Number(readFileSync(\"vite-exit-code\", \"utf-8\")) : 0);",
    "",
].join("\n");

/** Thrown in place of the backend's build, so a case can tell the front end's step finished and the backend's began. */
class BackendBuildStarted extends Error
{
    public static readonly displayName: string = "BackendBuildStarted";
}

describe("voltis build and the front end", () =>
{
    let applicationRoot: string;
    let captured: CapturedConsoleStreams;
    let backendSpy: ReturnType<typeof spyOn>;

    beforeEach(() =>
    {
        applicationRoot = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-build-command-")));

        // An installed application has a node_modules folder.
        mkdirSync(joinPath(applicationRoot, "node_modules"));
        captured = CapturedConsoleStreams.create();
        backendSpy = spyOn(BuildCommand.prototype as unknown as { compileArtefacts: () => Promise<void> }, "compileArtefacts")
            .mockImplementation(async () =>
            {
                throw new BackendBuildStarted("The backend's build started.");
            });
    });

    afterEach(() =>
    {
        backendSpy.mockRestore();
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    function writeFile(relativePath: string, content: string = ""): string
    {
        const absolutePath = joinPath(applicationRoot, relativePath);

        mkdirSync(dirnamePath(absolutePath), { recursive: true });
        writeFileSync(absolutePath, content, "utf-8");

        return absolutePath;
    }

    function installStandInVite(): string
    {
        writeFile("node_modules/vite/package.json", JSON.stringify({ name: "vite", version: "0.0.0-test" }));

        return writeFile("node_modules/vite/bin/vite.js", STAND_IN_VITE_SCRIPT);
    }

    async function runBuild(options: { readonly minify: boolean }): Promise<CommandRunOutcome>
    {
        const command = new BuildCommand();
        const io = new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams);

        return await CommandTestRunner.run({
            command: command,
            commandName: "build",
            signature: BuildCommand.signature,
            values: { minify: options.minify, compile: false, outdir: "dist" },
            application: null,
            basePath: applicationRoot,
            io: io,
            handle: async (input) => await command.handle(input),
        });
    }

    /** Run the build, which a case expects to reach the backend's build, where the stand-in stops it. */
    async function runBuildToTheBackend(options: { readonly minify: boolean }): Promise<void>
    {
        const failure = await FailureCapture.rejection(async () => await runBuild(options));

        expect(failure).toBeInstanceOf(BackendBuildStarted);
    }

    function viteRanWith(): readonly string[] | null
    {
        const recordPath = joinPath(applicationRoot, "vite-ran-with.json");

        return existsSync(recordPath) ? JSON.parse(readFileSync(recordPath, "utf-8")) as string[] : null;
    }

    test("an application with no Vite config file is told there is no front end to build, and its backend is built", async () =>
    {
        await runBuildToTheBackend({ minify: true });

        expect(captured.stdout()).toContain(
            "No Vite config file (vite.config.ts) in the application's root, so there is no front end to build."
        );
        expect(viteRanWith()).toBeNull();
    });

    test("with --minify, Vite builds from the application's root with its default minifying, and then the backend is built", async () =>
    {
        const configFile = writeFile("vite.config.ts");
        const viteScript = installStandInVite();

        await runBuildToTheBackend({ minify: true });

        expect(viteRanWith()).toEqual(["build"]);
        expect(captured.stdout()).toContain(`Building the front end with Vite ('${configFile}')...`);
        expect(captured.stdout()).toContain(`Spawning: ${process.execPath} ${viteScript} build`);
        expect(backendSpy).toHaveBeenCalledTimes(1);
    });

    test("without --minify, Vite is told not to minify", async () =>
    {
        writeFile("vite.config.ts");
        installStandInVite();

        await runBuildToTheBackend({ minify: false });

        expect(viteRanWith()).toEqual(["build", "--minify", "false"]);
    });

    test("a Vite build that fails stops the command before anything of the backend is built, naming Vite's exit code", async () =>
    {
        writeFile("vite.config.ts");
        writeFile("vite-exit-code", "3");
        installStandInVite();

        const outcome = await runBuild({ minify: true });

        expect(outcome.outcome).toBe("failed");
        expect(outcome.outcome === "failed" ? outcome.failure.message : "").toBe("vite build exited with code 3. The backend was not built.");
        expect(backendSpy).not.toHaveBeenCalled();
    });

    test("an application with a Vite config file and no vite installed is refused, naming the file, before the backend is built", async () =>
    {
        const configFile = writeFile("vite.config.ts");
        const outcome = await runBuild({ minify: true });

        expect(outcome.outcome).toBe("failed");
        expect(outcome.outcome === "failed" ? outcome.failure.message : "").toBe(
            `The application has a Vite config file ('${configFile}'), but \`vite\` is not installed. ` +
            "Add it to the application's development dependencies and install them."
        );
        expect(backendSpy).not.toHaveBeenCalled();
    });

    test("every path it prints is sanitised, tried with an application's folder whose name holds an escape sequence", async () =>
    {
        const hostileRoot = joinPath(applicationRoot, "shop\u001b[2J\u001b]0;owned\u0007");

        mkdirSync(joinPath(hostileRoot, "node_modules/vite/bin"), { recursive: true });
        writeFileSync(joinPath(hostileRoot, "vite.config.ts"), "", "utf-8");
        writeFileSync(joinPath(hostileRoot, "node_modules/vite/package.json"), JSON.stringify({ name: "vite", version: "0.0.0-test" }), "utf-8");
        writeFileSync(joinPath(hostileRoot, "node_modules/vite/bin/vite.js"), STAND_IN_VITE_SCRIPT, "utf-8");

        const rootWithoutControls = hostileRoot.replace(/[\u0000-\u001f\u007f-\u009f]/gu, "");

        applicationRoot = hostileRoot;

        try
        {
            await runBuildToTheBackend({ minify: true });
        }
        finally
        {
            applicationRoot = dirnamePath(hostileRoot);
        }

        const printed = captured.stdout() + captured.stderr();

        expect(printed).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u);
        expect(printed).toContain(`Starting production build for '${rootWithoutControls}'`);
        expect(printed).toContain(`Building the front end with Vite ('${rootWithoutControls}/vite.config.ts')...`);
        expect(printed).toContain(`${rootWithoutControls}/node_modules/vite/bin/vite.js build`);
    });

    test("the not-installed refusal sanitises the config file's path too", async () =>
    {
        const hostileRoot = joinPath(applicationRoot, "shop\u001b[2J");

        mkdirSync(joinPath(hostileRoot, "node_modules"), { recursive: true });
        writeFileSync(joinPath(hostileRoot, "vite.config.ts"), "", "utf-8");
        applicationRoot = hostileRoot;

        try
        {
            const outcome = await runBuild({ minify: true });

            expect(outcome.outcome === "failed" ? outcome.failure.message : "").not.toContain("\u001b");
            expect(outcome.outcome === "failed" ? outcome.failure.message : "").toContain(`'${hostileRoot.replace("\u001b", "")}/vite.config.ts'`);
        }
        finally
        {
            applicationRoot = dirnamePath(hostileRoot);
        }
    });
});

describe("voltis build and the bundler's command line", () =>
{
    let applicationRoot: string;
    let captured: CapturedConsoleStreams;
    let dependencyMapSpy: ReturnType<typeof spyOn>;
    let bundlerSpy: ReturnType<typeof spyOn>;

    beforeEach(() =>
    {
        applicationRoot = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-build-command-")));
        mkdirSync(joinPath(applicationRoot, "node_modules"));
        captured = CapturedConsoleStreams.create();

        // The dependency map is not what these cases are about, and the
        // bundler is not run: its command line is what they read.
        dependencyMapSpy = spyOn(BuildCommand.prototype as unknown as { compileArtefacts: () => Promise<void> }, "compileArtefacts")
            .mockImplementation(async () => {});
        bundlerSpy = spyOn(Bun, "spawn").mockImplementation((() => ({ exited: Promise.resolve(0) })) as never);
    });

    afterEach(() =>
    {
        bundlerSpy.mockRestore();
        dependencyMapSpy.mockRestore();
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    /** Run the build and hand back the command line the bundler was started with, without the `bun` before it. */
    async function bundlerArgumentsOf(options: { readonly compile: boolean }): Promise<readonly string[]>
    {
        const command = new BuildCommand();
        const io = new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams);
        const outcome = await CommandTestRunner.run({
            command: command,
            commandName: "build",
            signature: BuildCommand.signature,
            values: { minify: true, compile: options.compile, outdir: "dist" },
            application: null,
            basePath: applicationRoot,
            io: io,
            handle: async (input) => await command.handle(input),
        });

        expect(outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(bundlerSpy.mock.calls).toHaveLength(1);

        const commandLine = (bundlerSpy.mock.calls[0]?.[0] ?? []) as readonly string[];

        expect(commandLine.slice(0, 2)).toEqual(["bun", "build"]);

        return commandLine.slice(1);
    }

    test("with --compile, the bundler writes one executable named app in the output folder", async () =>
    {
        const bundlerArguments = await bundlerArgumentsOf({ compile: true });

        expect(bundlerArguments).toContain("--compile");
        expect(bundlerArguments[bundlerArguments.indexOf("--outfile") + 1]).toBe(joinPath(applicationRoot, "dist", "app"));
        expect(bundlerArguments).not.toContain("--outdir");
    });

    test("with --compile, the executable is built to read the application's package.json when it runs, so its config files can import the framework", async () =>
    {
        expect(await bundlerArgumentsOf({ compile: true })).toContain("--compile-autoload-package-json");
    });

    test("with --compile, the executable is built to read the application's tsconfig.json when it runs, so its config files can import through the application's paths", async () =>
    {
        expect(await bundlerArgumentsOf({ compile: true })).toContain("--compile-autoload-tsconfig");
    });

    test("without --compile, the bundler writes into the output folder and is told nothing about an executable", async () =>
    {
        const bundlerArguments = await bundlerArgumentsOf({ compile: false });

        expect(bundlerArguments[bundlerArguments.indexOf("--outdir") + 1]).toBe(joinPath(applicationRoot, "dist"));
        expect(bundlerArguments.filter((bundlerArgument) => bundlerArgument.startsWith("--compile"))).toEqual([]);
        expect(bundlerArguments).not.toContain("--outfile");
    });
});
