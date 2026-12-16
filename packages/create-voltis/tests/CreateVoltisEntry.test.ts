import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { TemporaryFolders } from "#voltis/modules/Testing/Internal/FileSystem/TemporaryFolders";
import { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";

import { ProjectName } from "../src/ProjectName";

/**
 * The command's entry, `bin/create-voltis.ts`, run as a real process the
 * way `bunx create-voltis` runs it: its wiring of the real dependencies,
 * the exit code it sets, and the question it asks when it is given no
 * name and no terminal to read an answer from. `--no-install` keeps every
 * case off the network.
 */

const ENTRY_PATH = fileURLToPath(new URL("../bin/create-voltis.ts", import.meta.url));
const PACKAGE_VERSION = (JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf-8")) as { version: string }).version;

SubprocessApp.installTeardown();
TemporaryFolders.installTeardown();

async function runEntry(commandLineArguments: readonly string[]): Promise<{ readonly workingDirectory: string; readonly run: Awaited<ReturnType<typeof SubprocessApp.runToExit>> }>
{
    const workingDirectory = await TemporaryFolders.create("voltis-create-voltis-entry-");
    const run = await SubprocessApp.runToExit(workingDirectory, { entry: ENTRY_PATH, arguments: commandLineArguments });

    return { workingDirectory, run };
}

describe("bin/create-voltis.ts", () =>
{
    test("makes an app in the folder it is run in, with --no-install, and exits 0", async () =>
    {
        const { workingDirectory, run } = await runEntry(["my-app", "--no-install"]);

        expect(run.exit).toEqual({ exitCode: 0, signalCode: null });
        expect(existsSync(joinPath(workingDirectory, "my-app", ".gitignore"))).toBe(true);
        expect(existsSync(joinPath(workingDirectory, "my-app", ".env"))).toBe(true);
        expect(run.standardOutput).toContain("  bun voltis key:generate\n");
    });

    test("--version prints the version in its package.json", async () =>
    {
        const { run } = await runEntry(["--version"]);

        expect(run.exit).toEqual({ exitCode: 0, signalCode: null });
        expect(run.standardOutput).toBe(`${PACKAGE_VERSION}\n`);
    });

    test("a refused name exits 1, with the rule on standard error", async () =>
    {
        const { run } = await runEntry(["../my-app", "--no-install"]);

        expect(run.exit).toEqual({ exitCode: 1, signalCode: null });
        expect(run.standardError).toContain(ProjectName.RULE);
    });

    test("with no name and no answer to read, it asks, then exits 1 saying no name was given", async () =>
    {
        const { workingDirectory, run } = await runEntry(["--no-install"]);

        expect(run.exit).toEqual({ exitCode: 1, signalCode: null });
        expect(run.standardOutput).toContain("Project name:");
        expect(run.standardError).toContain("No project name was given.");
        expect(existsSync(joinPath(workingDirectory, "my-app"))).toBe(false);
    });
});
