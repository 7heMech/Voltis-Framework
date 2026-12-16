import { describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { CommandOutput } from "../src/Contracts/CommandOutput";
import { SpawningBunCommandRunner } from "../src/SpawningBunCommandRunner";

/**
 * The runner behind `bun install` and `bun voltis key:generate`, against
 * real child processes running small scripts. It must run the Bun that
 * runs the command, in the folder given, with the environment this
 * process was started with and no input, relay what the child prints,
 * without its control characters, to the matching stream, and report
 * how the child ended.
 */

const WORKING_DIRECTORY = realpathSync(fileURLToPath(new URL("../template/", import.meta.url)));

class CapturedOutput implements CommandOutput
{
    public standardOutput: string = "";
    public standardError: string = "";

    public line(text: string): void
    {
        this.standardOutput += `${text}\n`;
    }

    public errorLine(text: string): void
    {
        this.standardError += `${text}\n`;
    }

    public write(text: string): void
    {
        this.standardOutput += text;
    }

    public writeError(text: string): void
    {
        this.standardError += text;
    }
}

/** Runs `bun -e <script>` in the starter's folder, and gives back the output and how the child ended. */
async function runScript(script: string): Promise<{ readonly output: CapturedOutput; readonly exit: Awaited<ReturnType<SpawningBunCommandRunner["run"]>> }>
{
    const output = new CapturedOutput();
    const exit = await new SpawningBunCommandRunner(output).run(["-e", script], WORKING_DIRECTORY);

    return { output, exit };
}

describe("SpawningBunCommandRunner", () =>
{
    test("runs the script in the folder given, and reports an exit of 0", async () =>
    {
        const { output, exit } = await runScript("console.log(process.cwd())");

        expect(output.standardOutput).toBe(`${WORKING_DIRECTORY}\n`);
        expect(exit).toEqual({ exitCode: 0, signalCode: null });
    });

    test("runs the Bun that runs the command", async () =>
    {
        const { output } = await runScript("console.log(process.execPath)");

        expect(output.standardOutput).toBe(`${process.execPath}\n`);
    });

    test("relays standard output and standard error to their own streams, without control characters, and keeps newlines", async () =>
    {
        const { output } = await runScript("process.stdout.write('a\\x1b[31mb\\nc\\n'); process.stderr.write('d\\x07e\\r\\n')");

        expect(output.standardOutput).toBe("a[31mb\nc\n");
        expect(output.standardError).toBe("de\n");
    });

    test("reports the code a child exits with", async () =>
    {
        const { exit } = await runScript("process.exit(3)");

        expect(exit).toEqual({ exitCode: 3, signalCode: null });
    });

    test("reports the signal that stopped a child, with no exit code", async () =>
    {
        const { exit } = await runScript("process.kill(process.pid, 'SIGTERM'); await Bun.sleep(5000)");

        expect(exit).toEqual({ exitCode: null, signalCode: "SIGTERM" });
    });

    test("gives the child the environment this process was started with", async () =>
    {
        const { output } = await runScript("console.log(process.env.PATH)");

        expect(output.standardOutput).toBe(`${process.env["PATH"]}\n`);
    });

    test("gives the child no input, so a read ends at once rather than waiting", async () =>
    {
        const { output } = await runScript("console.log(JSON.stringify(await Bun.stdin.text()))");

        expect(output.standardOutput).toBe("\"\"\n");
    });
});
