import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { EnvFileProbe } from "#voltis/modules/Console/Development/EnvFileProbe";
import type { EnvFileProbeOutcome } from "#voltis/modules/Console/Development/Types/EnvFileProbeOutcome";

/**
 * `voltis dev` learns which of its variables came from the application's
 * env files by asking Bun, through this probe. These cases run real Bun
 * in a temporary application root, so they pin that the probe reports
 * what Bun itself reads (quoting, `export` lines, `.env.local` and the
 * `.env.<mode>` file `NODE_ENV` picks) and nothing it was handed. Its
 * failures are driven by small scripts standing in for Bun, and each
 * reason must say what went wrong without repeating anything the
 * process wrote, which holds the files' values.
 */

let applicationRoot: string;

beforeEach(async () =>
{
    applicationRoot = await mkdtemp(joinPath(tmpdir(), "voltis-env-file-probe-"));
});

afterEach(async () =>
{
    await rm(applicationRoot, { recursive: true, force: true });
});

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

/** Writes an executable shell script that stands in for Bun, and returns its path. */
async function writeStandInForBun(scriptBody: string): Promise<string>
{
    const scriptPath = joinPath(applicationRoot, "stand-in", "bun");

    await writeFixtureFile(scriptPath, `#!/bin/sh\n${scriptBody}\n`);
    await chmod(scriptPath, 0o755);

    return scriptPath;
}

function valuesOf(outcome: EnvFileProbeOutcome): Record<string, string>
{
    if (outcome.outcome !== "read")
    {
        throw new Error(`The probe failed: ${outcome.reason}`);
    }

    return Object.fromEntries(outcome.values);
}

function reasonOf(outcome: EnvFileProbeOutcome): string
{
    if (outcome.outcome !== "failed")
    {
        throw new Error("The probe read the files, where the case expected it to fail.");
    }

    return outcome.reason;
}

describe("EnvFileProbe, reading the env files with real Bun", () =>
{
    test("reports each variable .env sets with the value Bun reads, quotes, export lines and comments included", async () =>
    {
        await writeFixtureFile(joinPath(applicationRoot, ".env"), [
            "# The application's name",
            "APP_NAME=\"Voltis App\"",
            "export MAIL_FROM=hello@example.test",
            "SINGLE_QUOTED='kept as written'",
            "EMPTY=",
            "",
        ].join("\n"));

        const outcome = await new EnvFileProbe().read(applicationRoot, {});

        expect(valuesOf(outcome)).toEqual({
            APP_NAME: "Voltis App",
            MAIL_FROM: "hello@example.test",
            SINGLE_QUOTED: "kept as written",
            EMPTY: "",
        });
    });

    test("an application with no env files sets nothing", async () =>
    {
        const outcome = await new EnvFileProbe().read(applicationRoot, {});

        expect(valuesOf(outcome)).toEqual({});
    });

    test("with no NODE_ENV, .env.local wins over .env and .env.development is read, as Bun reads them for any process", async () =>
    {
        await writeFixtureFile(joinPath(applicationRoot, ".env"), "SHARED=from-env\nONLY_ENV=env\n");
        await writeFixtureFile(joinPath(applicationRoot, ".env.local"), "SHARED=from-local\n");
        await writeFixtureFile(joinPath(applicationRoot, ".env.development"), "MODE_FILE=development\n");
        await writeFixtureFile(joinPath(applicationRoot, ".env.production"), "MODE_FILE=production\n");

        const outcome = await new EnvFileProbe().read(applicationRoot, {});

        expect(valuesOf(outcome)).toEqual({ SHARED: "from-local", ONLY_ENV: "env", MODE_FILE: "development" });
    });

    test("NODE_ENV handed in picks .env.production, and is not itself reported, since the files did not set it", async () =>
    {
        await writeFixtureFile(joinPath(applicationRoot, ".env.development"), "MODE_FILE=development\n");
        await writeFixtureFile(joinPath(applicationRoot, ".env.production"), "MODE_FILE=production\n");

        const outcome = await new EnvFileProbe().read(applicationRoot, { NODE_ENV: "production" });

        expect(valuesOf(outcome)).toEqual({ MODE_FILE: "production" });
    });

    test("a variable handed in that the files also set keeps the handed value, so it is not reported as the files'", async () =>
    {
        await writeFixtureFile(joinPath(applicationRoot, ".env"), "APP_NAME=from-file\nAPP_PORT=3000\n");

        const outcome = await new EnvFileProbe().read(applicationRoot, { APP_NAME: "from-shell" });

        expect(valuesOf(outcome)).toEqual({ APP_PORT: "3000" });
    });
});

describe("EnvFileProbe, when Bun cannot report the files", () =>
{
    test("an executable that cannot be started is a failure naming that Bun could not be started", async () =>
    {
        const outcome = await new EnvFileProbe(joinPath(applicationRoot, "no-such-bun")).read(applicationRoot, {});

        expect(reasonOf(outcome)).toStartWith("Bun could not be started: ");
    });

    test("an exit code other than 0 is a failure naming the code", async () =>
    {
        const outcome = await new EnvFileProbe(await writeStandInForBun("exit 3")).read(applicationRoot, {});

        expect(reasonOf(outcome)).toBe("Bun exited with code 3");
    });

    test("a process ended by a signal is a failure naming the signal, not the timeout", async () =>
    {
        const outcome = await new EnvFileProbe(await writeStandInForBun("kill -TERM $$")).read(applicationRoot, {});

        expect(reasonOf(outcome)).toBe("Bun was ended by SIGTERM");
    });

    test("a process still running after the timeout is killed, and the failure names the timeout", async () =>
    {
        const outcome = await new EnvFileProbe(await writeStandInForBun("exec sleep 5"), 200).read(applicationRoot, {});

        expect(reasonOf(outcome)).toBe("Bun was still running after 200 ms, and was stopped");
    }, 5_000);

    test("output that is not JSON is a failure whose reason does not repeat what was written", async () =>
    {
        const outcome = await new EnvFileProbe(await writeStandInForBun("printf 'SECRET_VALUE_d41c not json'")).read(applicationRoot, {});

        expect(reasonOf(outcome)).toBe("Bun wrote something other than its variables as JSON");
        expect(reasonOf(outcome)).not.toContain("SECRET_VALUE_d41c");
    });

    test("JSON that is not an object of variables is a failure", async () =>
    {
        const outcome = await new EnvFileProbe(await writeStandInForBun("printf '[\"SECRET_VALUE_d41c\"]'")).read(applicationRoot, {});

        expect(reasonOf(outcome)).toBe("Bun wrote something other than an object of variables");
    });

    test("a variable written as something other than text is a failure naming the variable and not its value", async () =>
    {
        const outcome = await new EnvFileProbe(await writeStandInForBun("printf '{\"APP_PORT\":31337}'")).read(applicationRoot, {});

        expect(reasonOf(outcome)).toBe("Bun wrote the variable 'APP_PORT' as something other than text");
        expect(reasonOf(outcome)).not.toContain("31337");
    });

    test("a variable named __proto__ is refused by the prototype-safe parse, with a reason that says why", async () =>
    {
        const outcome = await new EnvFileProbe(await writeStandInForBun("printf '{\"__proto__\":\"SECRET_VALUE_d41c\"}'")).read(applicationRoot, {});

        expect(reasonOf(outcome)).toBe("an env file sets a variable whose name, such as __proto__, cannot be carried safely");
        expect(reasonOf(outcome)).not.toContain("SECRET_VALUE_d41c");
    });
});
