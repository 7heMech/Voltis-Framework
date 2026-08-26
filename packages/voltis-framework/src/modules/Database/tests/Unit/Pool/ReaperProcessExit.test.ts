import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { join as joinPath } from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

/**
 * The reaper's interval must be unref'd: it exists to maintain the
 * pool while the app runs, never to keep the process alive. Only a
 * real subprocess can prove that — in-process tests share this
 * runner's event loop, where other handles mask the difference.
 *
 * The probe uses the PRODUCTION reaper cadence (no interval
 * override), so the signal is unambiguous: a ref'd interval would
 * hold the child for at least one 10-second tick, while an unref'd
 * one lets it exit as soon as the script ends.
 */

const MODULES_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

let temporaryDirectoryPath: string;

beforeEach(async () => {
    temporaryDirectoryPath = await mkdtemp(joinPath(tmpdir(), "voltis-pool-exit-"));
});

afterEach(async () => {
    await rm(temporaryDirectoryPath, { recursive: true, force: true });
});

function buildProbeScript(): string
{
    const connectionPoolPath = joinPath(MODULES_ROOT, "Database", "Pool", "ConnectionPool.ts");
    const fakeConnectionPath = joinPath(MODULES_ROOT, "Testing", "Internal", "Database", "FakeDriverConnection.ts");

    return `
const { ConnectionPool } = await import(${JSON.stringify(connectionPoolPath)});
const { FakeDriverConnection } = await import(${JSON.stringify(fakeConnectionPath)});

const pool = new ConnectionPool(
    "exit-probe",
    "write",
    { min: 0, max: 2, acquireTimeoutMs: 1000, idleTimeoutSeconds: 60, maxLifetimeSeconds: 1800, validatePingAfterIdleSeconds: 60 },
    async () => new FakeDriverConnection(),
    () => {}
);

const connection = await pool.acquire();
await pool.release(connection);
console.log("REAPER_ARMED_MAIN_ENDED");
`;
}

describe("ConnectionPool — reaper process-exit behaviour", () => {
    test("a process that used a pool exits promptly once its work ends — the reaper interval never keeps it alive", async () => {
        const probeScriptPath = joinPath(temporaryDirectoryPath, "reaper-exit-probe.ts");
        await writeFile(probeScriptPath, buildProbeScript(), "utf-8");

        const spawnedAt = performance.now();
        const probeProcess = Bun.spawn({
            cmd: ["bun", probeScriptPath],
            stdout: "pipe",
            stderr: "pipe",
        });

        const exitOutcome = await Promise.race([
            probeProcess.exited,
            Bun.sleep(8_000).then(() => "held alive" as const),
        ]);
        const elapsedMs = performance.now() - spawnedAt;

        if (exitOutcome === "held alive")
        {
            probeProcess.kill();
            throw new Error(
                "the probe process was still alive after 8s — a ref'd reaper interval is holding it open"
            );
        }

        const probeStdout = await new Response(probeProcess.stdout).text();
        const probeStderr = await new Response(probeProcess.stderr).text();

        expect(probeProcess.exitCode).toBe(0);
        expect(probeStdout).toContain("REAPER_ARMED_MAIN_ENDED");
        expect(probeStderr).toBe("");
        // Well inside one production reaper interval (10s): the exit
        // did not wait out a tick.
        expect(elapsedMs).toBeLessThan(5_000);
    }, 15_000);
});
