import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import packageDefinition from "../../../../../package.json" with { type: "json" };

import { ConsoleBootstrap } from "@voltis/modules/Console/ConsoleBootstrap";

/**
 * ConsoleBootstrap has no stream seam by design — it IS the process
 * entry — so these tests run it in-process and capture the real
 * process streams around each call. The write methods are restored in
 * a finally block, so a failing assertion can never leak the patch.
 *
 * Filesystem state (a non-project directory, a project whose
 * `bootstrap/App.ts` misbehaves) cannot be committed, so every test
 * builds it in a temp dir and tears it down in afterEach.
 */
type CapturedRun = {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
};

async function runBootstrapCaptured(
    currentWorkingDirectory: string,
    argumentVector: readonly string[]
): Promise<CapturedRun>
{
    let stdoutText = "";
    let stderrText = "";

    const originalStdoutWrite = process.stdout.write;
    const originalStderrWrite = process.stderr.write;

    process.stdout.write = (function (chunk: string | Uint8Array): boolean
    {
        stdoutText += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);

        return true;
    }) as typeof process.stdout.write;

    process.stderr.write = (function (chunk: string | Uint8Array): boolean
    {
        stderrText += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);

        return true;
    }) as typeof process.stderr.write;

    try
    {
        const exitCode = await new ConsoleBootstrap().run({
            currentWorkingDirectory: currentWorkingDirectory,
            argumentVector: argumentVector,
        });

        return { exitCode: exitCode, stdout: stdoutText, stderr: stderrText };
    }
    finally
    {
        process.stdout.write = originalStdoutWrite;
        process.stderr.write = originalStderrWrite;
    }
}

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

/** Marks `root` as a Voltis project by creating `bootstrap/App.ts` with the given source. */
async function writeAppBootstrap(root: string, source: string): Promise<void>
{
    await writeFixtureFile(joinPath(root, "bootstrap", "App.ts"), source);
}

/**
 * Plants a command source file whose two classes share one command
 * name — a manifest authoring error that makes the compiler throw
 * `DuplicateCommandNameError`. The file is only ever AST-scanned,
 * never imported, so the unresolvable import specifier is harmless.
 */
async function writeDuplicateCommandDeclarations(root: string): Promise<void>
{
    await writeFixtureFile(
        joinPath(root, "modules", "Ledger", "Interface", "Commands", "DupeCommands.ts"),
        `import { Command, defineSignature } from "voltis/console";

export class FirstDupeCommand extends Command
{
    public static readonly signature = defineSignature("dupe:name");

    public async handle(): Promise<number>
    {
        return 0;
    }
}

export class SecondDupeCommand extends Command
{
    public static readonly signature = defineSignature("dupe:name");

    public async handle(): Promise<number>
    {
        return 0;
    }
}
`
    );
}

let tempRoot: string;

beforeEach(async () => {
    tempRoot = await mkdtemp(joinPath(tmpdir(), "voltis-console-bootstrap-"));
});

afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
});

describe("ConsoleBootstrap", () => {
    describe("--version short-circuit", () => {
        test("--version prints exactly `voltis <version> (bun <version>)` and exits 0 from any directory", async () => {
            const run = await runBootstrapCaptured(tempRoot, ["--version"]);

            expect(run.exitCode).toBe(0);
            expect(run.stdout.trim()).toBe(`voltis ${packageDefinition.version} (bun ${Bun.version})`);
            expect(run.stderr).toBe("");
        });

        test("-V is the short form of the same answer", async () => {
            const run = await runBootstrapCaptured(tempRoot, ["-V"]);

            expect(run.exitCode).toBe(0);
            expect(run.stdout.trim()).toBe(`voltis ${packageDefinition.version} (bun ${Bun.version})`);
        });

        test("--version wins even when a command name is also present — nothing else runs", async () => {
            const run = await runBootstrapCaptured(tempRoot, ["build", "--version"]);

            expect(run.exitCode).toBe(0);
            expect(run.stdout.trim()).toBe(`voltis ${packageDefinition.version} (bun ${Bun.version})`);
        });
    });

    describe("outside a Voltis project", () => {
        test("an application-tier command fails with guidance to run inside a project, exit 1", async () => {
            const run = await runBootstrapCaptured(tempRoot, ["serve"]);

            expect(run.exitCode).toBe(1);
            expect(run.stderr).toContain("Command 'serve' needs a booted Voltis application");
            expect(run.stderr).toContain("run it from inside a Voltis project directory");
        });
    });

    describe("inside a Voltis project — paths that never import bootstrap/App.ts", () => {
        test("a bare invocation renders the command list on the bootless kernel without importing bootstrap/App.ts", async () => {
            // The App.ts throws at import time — if the bare list view
            // imported it, this run would fail loudly instead of
            // rendering the list.
            await writeAppBootstrap(tempRoot, `throw new Error("kaboom at import time");\n`);

            const run = await runBootstrapCaptured(tempRoot, []);

            expect(run.exitCode).toBe(0);
            expect(run.stdout).toContain("Available commands");
            expect(run.stdout).toContain("build");
            expect(run.stderr).not.toContain("kaboom");
        });

        test("`<command> --help` renders help from the bootless kernel without importing bootstrap/App.ts", async () => {
            await writeAppBootstrap(tempRoot, `throw new Error("kaboom at import time");\n`);

            const run = await runBootstrapCaptured(tempRoot, ["serve", "--help"]);

            expect(run.exitCode).toBe(0);
            expect(run.stdout).toContain("voltis serve");
            expect(run.stderr).not.toContain("kaboom");
        });
    });

    describe("application tier — boot and dispatch wiring", () => {
        test("a userland command boots via bootForCommand with the full argv, then hands the same argv to handleCommand", async () => {
            // The stub factory writes markers to stdout so the wiring is
            // observable through the same captured streams as every other
            // bootstrap test — no real Application ever boots here.
            await writeAppBootstrap(tempRoot, `
export function createApplication()
{
    return {
        bootForCommand: async function (argumentVector)
        {
            process.stdout.write("BOOT_FOR_COMMAND:" + JSON.stringify(argumentVector) + "\\n");
        },
        handleCommand: async function (argumentVector)
        {
            process.stdout.write("HANDLE_COMMAND:" + JSON.stringify(argumentVector) + "\\n");

            return 0;
        },
        shutdown: async function ()
        {
            process.stdout.write("SHUTDOWN\\n");
        },
    };
}
`);

            const run = await runBootstrapCaptured(tempRoot, ["ledger:record", "42", "--dry-run"]);

            expect(run.exitCode).toBe(0);
            // bootForCommand receives the FULL argv (flags included) so the
            // boot logging policy can read verbosity and the command name.
            expect(run.stdout).toContain("BOOT_FOR_COMMAND:[\"ledger:record\",\"42\",\"--dry-run\"]");
            expect(run.stdout).toContain("HANDLE_COMMAND:[\"ledger:record\",\"42\",\"--dry-run\"]");
            expect(run.stdout.indexOf("BOOT_FOR_COMMAND:")).toBeLessThan(run.stdout.indexOf("HANDLE_COMMAND:"));
            // The close story: a settled one-shot dispatch is followed by the
            // application's graceful shutdown before the exit code returns.
            expect(run.stdout.indexOf("HANDLE_COMMAND:")).toBeLessThan(run.stdout.indexOf("SHUTDOWN"));
        });
    });

    describe("application tier — boot failures are contained, never unhandled", () => {
        test("a bootstrap/App.ts that throws at import time yields exit 1 with the load failure on stderr", async () => {
            await writeAppBootstrap(tempRoot, `throw new Error("kaboom at import time");\n`);

            const run = await runBootstrapCaptured(tempRoot, ["serve"]);

            expect(run.exitCode).toBe(1);
            expect(run.stderr).toContain("Failed to load '");
            expect(run.stderr).toContain("kaboom at import time");
        });

        test("a bootstrap/App.ts Bun cannot parse is followed by the place it points at, the line of code and its marker", async () => {
            await writeAppBootstrap(tempRoot, "export const a = 1;\nexport const b = (;\n");

            const run = await runBootstrapCaptured(tempRoot, ["serve"]);

            expect(run.exitCode).toBe(1);
            expect(run.stderr).toContain("Failed to load '");
            expect(run.stderr).toContain(`at ${joinPath(tempRoot, "bootstrap", "App.ts")}:2:19`);
            expect(run.stderr).toContain("2 | export const b = (;");
            expect(run.stderr).toContain(`  | ${" ".repeat(18)}^`);
        });

        test("a bootstrap/App.ts that throws at import time has no frame: the error points at no place", async () => {
            await writeAppBootstrap(tempRoot, `throw new Error("kaboom at import time");\n`);

            const run = await runBootstrapCaptured(tempRoot, ["serve"]);

            expect(run.stderr).not.toContain(" | ");
        });

        test("a bootstrap/App.ts without a createApplication export yields exit 1 with the export guidance", async () => {
            await writeAppBootstrap(tempRoot, `export const notTheFactory = true;\n`);

            const run = await runBootstrapCaptured(tempRoot, ["serve"]);

            expect(run.exitCode).toBe(1);
            expect(run.stderr).toContain("does not export a createApplication(basePath) function");
        });
    });

    describe("bootless commands route before manifest compilation", () => {
        test("a bootless command dispatches even when a userland command declaration is broken — the recovery tier stays available", async () => {
            await writeAppBootstrap(tempRoot, `throw new Error("kaboom at import time");\n`);
            await writeDuplicateCommandDeclarations(tempRoot);

            const run = await runBootstrapCaptured(tempRoot, ["build", "--help"]);

            expect(run.exitCode).toBe(0);
            expect(run.stdout).toContain("voltis build");
            expect(run.stderr).not.toContain("dupe:name");
        });

        test("the list view still fails loud on the same broken declaration — a half-true command list never renders", async () => {
            await writeAppBootstrap(tempRoot, `throw new Error("kaboom at import time");\n`);
            await writeDuplicateCommandDeclarations(tempRoot);

            const run = await runBootstrapCaptured(tempRoot, ["list"]);

            expect(run.exitCode).toBe(1);
            expect(run.stderr).toContain("dupe:name");
        });

        test("an application-tier dispatch compiles no manifest in the bootstrap — the booted app owns its own", async () => {
            await writeDuplicateCommandDeclarations(tempRoot);
            await writeAppBootstrap(tempRoot, `
export function createApplication()
{
    return {
        bootForCommand: async function () {},
        handleCommand: async function ()
        {
            return 0;
        },
        shutdown: async function () {},
    };
}
`);

            const run = await runBootstrapCaptured(tempRoot, ["ledger:record"]);

            expect(run.exitCode).toBe(0);
            expect(run.stderr).not.toContain("dupe:name");
        });
    });

    describe("application tier — dispatch-setup failures are contained, never unhandled", () => {
        test("a throw escaping the application's handleCommand renders its message and exits 1", async () => {
            await writeAppBootstrap(tempRoot, `
export function createApplication()
{
    return {
        bootForCommand: async function () {},
        handleCommand: async function ()
        {
            throw new Error("Duplicate command name 'dupe:name' is declared twice.");
        },
        shutdown: async function () {},
    };
}
`);

            const run = await runBootstrapCaptured(tempRoot, ["ledger:record"]);

            expect(run.exitCode).toBe(1);
            expect(run.stderr).toContain("Duplicate command name 'dupe:name' is declared twice.");
        });

        test("a rejecting shutdown() exits 1 even when the command itself succeeded — an unclean teardown is not a clean run", async () => {
            await writeAppBootstrap(tempRoot, `
export function createApplication()
{
    return {
        bootForCommand: async function () {},
        handleCommand: async function ()
        {
            return 0;
        },
        shutdown: async function ()
        {
            throw new Error("the pool drain hung past its budget");
        },
    };
}
`);

            const run = await runBootstrapCaptured(tempRoot, ["ledger:record"]);

            expect(run.exitCode).toBe(1);
            expect(run.stderr).toContain("the pool drain hung past its budget");
        });
    });
});
