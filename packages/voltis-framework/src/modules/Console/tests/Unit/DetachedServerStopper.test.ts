import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";

import { DetachedServerStopper } from "@voltis/modules/Console/ServerControl/DetachedServerStopper";
import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";

// Two cases genuinely elapse production wait constants with no
// injection seam — the 5000ms SHUTDOWN_BUDGET_BUFFER_MS on the
// snapshot-derived wait, and the 2000ms post-SIGKILL grace of a
// process that survives it — so they run behind `VOLTIS_TEST_SLOW=true`
// (the `test:all:slow` script). Every branch they pin also has a fast
// sibling in the default suite (override-driven budgets, SIGKILL that
// succeeds).
const slowTest = test.skipIf(slowTestsEnabled() === false);
import { ServerInstanceRecorder } from "@voltis/modules/Server/Instance/ServerInstanceRecorder";
import { ServerPidFile } from "@voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "@voltis/modules/Server/Instance/ServerStatusFile";
import type { ServerStatusSnapshot } from "@voltis/modules/Server/Instance/ServerStatusFile";

/**
 * The pid every fixture records. It never names a real process — the
 * scripted signaller below answers every probe and signal for it, so
 * no test can ever touch a live OS process.
 */
const RECORDED_PID = 424_242;

/** How the scripted process reacts to the signals the stopper sends. */
type LivenessScript = "dead-from-the-start" | "dies-on-terminate" | "dies-on-kill" | "always-alive";

type SignallerScript = {
    readonly liveness: LivenessScript;
    /** `already-gone` makes `terminate()` report an undelivered signal (the ESRCH shape) instead of delivering. */
    readonly terminateResult?: "delivered" | "already-gone";
    readonly terminateThrows?: Error;
    readonly killThrows?: Error;
};

/**
 * A `ProcessSignaller` stand-in driven entirely by a script: liveness
 * answers come from the scripted state machine (never the OS), and
 * every isAlive/terminate/kill call is recorded so tests can pin
 * exactly which signals were sent, to which pid, and how often.
 */
class ScriptedProcessSignaller extends ProcessSignaller
{
    public readonly terminatedPids: number[] = [];
    public readonly killedPids: number[] = [];
    public readonly alivenessCheckedPids: number[] = [];

    private currentlyAlive: boolean;
    private readonly script: SignallerScript;

    public constructor(script: SignallerScript)
    {
        super();
        this.script = script;
        this.currentlyAlive = script.liveness !== "dead-from-the-start";
    }

    public override isAlive(pid: number): boolean
    {
        this.alivenessCheckedPids.push(pid);

        return this.currentlyAlive;
    }

    public override terminate(pid: number): boolean
    {
        this.terminatedPids.push(pid);

        if (this.script.terminateThrows !== undefined)
        {
            throw this.script.terminateThrows;
        }

        if (this.script.terminateResult === "already-gone")
        {
            return false;
        }

        if (this.script.liveness === "dies-on-terminate")
        {
            this.currentlyAlive = false;
        }

        return true;
    }

    public override kill(pid: number): boolean
    {
        this.killedPids.push(pid);

        if (this.script.killThrows !== undefined)
        {
            throw this.script.killThrows;
        }

        if (this.script.liveness === "dies-on-kill")
        {
            this.currentlyAlive = false;
        }

        return true;
    }

    /** Lets a test end the scripted process's life mid-wait, independent of any signal. */
    public markDead(): void
    {
        this.currentlyAlive = false;
    }
}

let tempBasePath: string;

function createStopper(script: SignallerScript): { stopper: DetachedServerStopper; signaller: ScriptedProcessSignaller }
{
    const signaller = new ScriptedProcessSignaller(script);
    const stopper = new DetachedServerStopper({ basePath: tempBasePath, signaller: signaller });

    return { stopper: stopper, signaller: signaller };
}

function pidFilePath(): string
{
    return new ServerPidFile(tempBasePath).path;
}

function statusFilePath(): string
{
    return new ServerStatusFile(tempBasePath).path;
}

function writeRecordedPid(pid: number = RECORDED_PID): void
{
    new ServerPidFile(tempBasePath).write(pid);
}

function writeRawPidFile(contents: string): void
{
    mkdirSync(dirname(pidFilePath()), { recursive: true });
    writeFileSync(pidFilePath(), contents, "utf-8");
}

function buildSnapshot(overrides: Partial<ServerStatusSnapshot>): ServerStatusSnapshot
{
    return {
        pid: RECORDED_PID,
        startedAt: new Date(Date.now() - 60_000).toISOString(),
        heartbeatAt: new Date().toISOString(),
        hostname: "127.0.0.1",
        port: 8080,
        url: "http://127.0.0.1:8080",
        appName: "Fixture App",
        environment: "testing",
        requestsServed: 12,
        activeRequests: 0,
        resolvedShutdownTimeoutMs: 100,
        entry: "main.ts",
        logFiles: [],
        ...overrides,
    };
}

function writeSnapshot(overrides: Partial<ServerStatusSnapshot> = {}): void
{
    new ServerStatusFile(tempBasePath).write(buildSnapshot(overrides));
}

/** A heartbeat timestamp comfortably older than the corroboration freshness window. */
function staleHeartbeatIso(): string
{
    return new Date(Date.now() - DetachedServerStopper.HEARTBEAT_FRESHNESS_WINDOW_MS - 60_000).toISOString();
}

/** A heartbeat timestamp comfortably beyond the freshness window in the FUTURE. */
function futureHeartbeatIso(): string
{
    return new Date(Date.now() + DetachedServerStopper.HEARTBEAT_FRESHNESS_WINDOW_MS + 60_000).toISOString();
}

describe("DetachedServerStopper", () =>
{
    beforeEach(async () =>
    {
        tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-detached-stopper-"));
    });

    afterEach(async () =>
    {
        await rm(tempBasePath, { recursive: true, force: true });
    });

    describe("not-running outcomes and stale-file sweeping", () =>
    {
        test("reports not-running with cleanedStaleFiles false when neither a pid file nor a status file exists", async () =>
        {
            const { stopper, signaller } = createStopper({ liveness: "always-alive" });

            const report = await stopper.stop();

            expect(report).toEqual({ outcome: "not-running", cleanedStaleFiles: false });
            // Nothing on disk named a pid, so no process may be probed or signalled.
            expect(signaller.alivenessCheckedPids).toEqual([]);
            expect(signaller.terminatedPids).toEqual([]);
            expect(signaller.killedPids).toEqual([]);
        });

        test("sweeps a malformed pid file without probing any process and reports cleanedStaleFiles true", async () =>
        {
            writeRawPidFile("not-a-pid\n");

            const { stopper, signaller } = createStopper({ liveness: "always-alive" });

            const report = await stopper.stop();

            expect(report).toEqual({ outcome: "not-running", cleanedStaleFiles: true });
            expect(existsSync(pidFilePath())).toBe(false);
            // Contents that never yielded a pid must never reach a liveness probe or a signal.
            expect(signaller.alivenessCheckedPids).toEqual([]);
            expect(signaller.terminatedPids).toEqual([]);
        });

        test("sweeps an orphaned status file left behind without a pid file and reports cleanedStaleFiles true", async () =>
        {
            writeSnapshot();

            const { stopper, signaller } = createStopper({ liveness: "always-alive" });

            const report = await stopper.stop();

            expect(report).toEqual({ outcome: "not-running", cleanedStaleFiles: true });
            expect(existsSync(statusFilePath())).toBe(false);
            expect(signaller.terminatedPids).toEqual([]);
        });

        test("treats a recorded pid whose process is dead as not running, removing both files after a single liveness probe", async () =>
        {
            writeRecordedPid();
            writeSnapshot();

            const { stopper, signaller } = createStopper({ liveness: "dead-from-the-start" });

            const report = await stopper.stop();

            expect(report).toEqual({ outcome: "not-running", cleanedStaleFiles: true });
            expect(existsSync(pidFilePath())).toBe(false);
            expect(existsSync(statusFilePath())).toBe(false);
            // The dead-pid conclusion comes from the liveness gate: exactly one probe,
            // and never a signal to a pid the OS may already have recycled.
            expect(signaller.alivenessCheckedPids).toEqual([RECORDED_PID]);
            expect(signaller.terminatedPids).toEqual([]);
            expect(signaller.killedPids).toEqual([]);
        });
    });

    describe("the graceful SIGTERM path", () =>
    {
        test("reports stopped with forced false when the process dies on SIGTERM, removes both files, and never sends SIGKILL", async () =>
        {
            writeRecordedPid();
            writeSnapshot();

            const { stopper, signaller } = createStopper({ liveness: "dies-on-terminate" });

            const report = await stopper.stop({ timeoutOverrideMs: 500 });

            expect(report.outcome).toBe("stopped");

            if (report.outcome !== "stopped")
            {
                throw new Error("unreachable");
            }

            expect(report.pid).toBe(RECORDED_PID);
            expect(report.forced).toBe(false);
            // Death is seen on the first liveness poll, so almost none of the budget is consumed.
            expect(report.waitedMs).toBeLessThan(500);
            expect(signaller.terminatedPids).toEqual([RECORDED_PID]);
            // A graceful death must never be followed by an escalation.
            expect(signaller.killedPids).toEqual([]);
            expect(existsSync(pidFilePath())).toBe(false);
            expect(existsSync(statusFilePath())).toBe(false);
        });

        test("treats an undelivered SIGTERM (process vanished between the liveness gate and the signal) as stopped with waitedMs exactly 0", async () =>
        {
            writeRecordedPid();
            writeSnapshot();

            const { stopper, signaller } = createStopper({
                liveness: "always-alive",
                terminateResult: "already-gone",
            });

            const report = await stopper.stop({ timeoutOverrideMs: 500 });

            expect(report).toEqual({ outcome: "stopped", pid: RECORDED_PID, forced: false, waitedMs: 0 });
            // The undelivered-signal branch concludes without ever polling: the only
            // liveness probe on record is the initial gate.
            expect(signaller.alivenessCheckedPids).toEqual([RECORDED_PID]);
            expect(signaller.killedPids).toEqual([]);
            expect(existsSync(pidFilePath())).toBe(false);
            expect(existsSync(statusFilePath())).toBe(false);
        });

        test("reports unsignallable with the SIGTERM error's reason when the signal cannot be delivered, never escalating to SIGKILL", async () =>
        {
            writeRecordedPid();
            writeSnapshot();

            const { stopper, signaller } = createStopper({
                liveness: "always-alive",
                terminateThrows: new Error("EPERM: not permitted to send SIGTERM to pid 424242"),
            });

            const report = await stopper.stop({ timeoutOverrideMs: 500 });

            // The reason must be the SIGTERM failure's own message — pinning that this
            // catch fired, not the SIGKILL escalation's catch.
            expect(report).toEqual({
                outcome: "unsignallable",
                pid: RECORDED_PID,
                reason: "EPERM: not permitted to send SIGTERM to pid 424242",
            });
            expect(signaller.killedPids).toEqual([]);
        });
    });

    describe("SIGKILL escalation and identity corroboration", () =>
    {
        test("the corroboration freshness window always outlasts a single heartbeat interval, so a healthy server's latest beat corroborates", () =>
        {
            expect(DetachedServerStopper.HEARTBEAT_FRESHNESS_WINDOW_MS)
                .toBeGreaterThan(ServerInstanceRecorder.HEARTBEAT_INTERVAL_MS);
        });

        test("escalates to SIGKILL once the graceful window lapses when a fresh matching snapshot corroborates the pid, reporting stopped forced true", async () =>
        {
            writeRecordedPid();
            // Matching pid and a just-written heartbeat: full corroboration. The four
            // kill-skipped tests below each flip exactly one of these dimensions.
            writeSnapshot();

            const { stopper, signaller } = createStopper({ liveness: "dies-on-kill" });

            const report = await stopper.stop({ timeoutOverrideMs: 60 });

            expect(report.outcome).toBe("stopped");

            if (report.outcome !== "stopped")
            {
                throw new Error("unreachable");
            }

            expect(report.pid).toBe(RECORDED_PID);
            expect(report.forced).toBe(true);
            // The full graceful window was exhausted before the escalation fired.
            expect(report.waitedMs).toBeGreaterThanOrEqual(60);
            expect(report.waitedMs).toBeLessThan(3000);
            expect(signaller.terminatedPids).toEqual([RECORDED_PID]);
            expect(signaller.killedPids).toEqual([RECORDED_PID]);
            expect(existsSync(pidFilePath())).toBe(false);
            expect(existsSync(statusFilePath())).toBe(false);
        });

        test("skips SIGKILL when no status snapshot exists to corroborate the pid's identity", async () =>
        {
            writeRecordedPid();
            // No snapshot at all — the only corroboration lapse in play.

            const { stopper, signaller } = createStopper({ liveness: "always-alive" });

            const report = await stopper.stop({ timeoutOverrideMs: 60 });

            expect(report.outcome).toBe("kill-skipped-uncorroborated");

            if (report.outcome !== "kill-skipped-uncorroborated")
            {
                throw new Error("unreachable");
            }

            expect(report.pid).toBe(RECORDED_PID);
            // SIGTERM is always safe to send; only the hard kill needs proof of identity.
            expect(signaller.terminatedPids).toEqual([RECORDED_PID]);
            expect(signaller.killedPids).toEqual([]);
        });

        test("skips SIGKILL when the snapshot's pid does not match the recorded pid", async () =>
        {
            writeRecordedPid();
            // Heartbeat fresh — the pid mismatch is the only corroboration lapse in play.
            writeSnapshot({ pid: RECORDED_PID + 1 });

            const { stopper, signaller } = createStopper({ liveness: "always-alive" });

            const report = await stopper.stop({ timeoutOverrideMs: 60 });

            expect(report.outcome).toBe("kill-skipped-uncorroborated");

            if (report.outcome !== "kill-skipped-uncorroborated")
            {
                throw new Error("unreachable");
            }

            expect(report.pid).toBe(RECORDED_PID);
            expect(signaller.terminatedPids).toEqual([RECORDED_PID]);
            expect(signaller.killedPids).toEqual([]);
        });

        test("skips SIGKILL when the snapshot's heartbeat is older than the freshness window", async () =>
        {
            writeRecordedPid();
            // Pid matches — the stale heartbeat is the only corroboration lapse in play.
            writeSnapshot({ heartbeatAt: staleHeartbeatIso() });

            const { stopper, signaller } = createStopper({ liveness: "always-alive" });

            const report = await stopper.stop({ timeoutOverrideMs: 60 });

            expect(report.outcome).toBe("kill-skipped-uncorroborated");

            if (report.outcome !== "kill-skipped-uncorroborated")
            {
                throw new Error("unreachable");
            }

            expect(report.pid).toBe(RECORDED_PID);
            expect(signaller.terminatedPids).toEqual([RECORDED_PID]);
            expect(signaller.killedPids).toEqual([]);
        });

        test("skips SIGKILL when the snapshot's heartbeat is dated in the future — freshness is bounded on both sides", async () =>
        {
            writeRecordedPid();
            // Pid matches — the future-dated heartbeat is the only corroboration
            // lapse in play. Regression: a one-sided age check (age <= window) is
            // satisfied by ANY negative age, so a wall clock stepped back since the
            // write let a genuinely stale snapshot corroborate forever — and the
            // SIGKILL it gates could reach a recycled pid.
            writeSnapshot({ heartbeatAt: futureHeartbeatIso() });

            const { stopper, signaller } = createStopper({ liveness: "always-alive" });

            const report = await stopper.stop({ timeoutOverrideMs: 60 });

            expect(report.outcome).toBe("kill-skipped-uncorroborated");

            if (report.outcome !== "kill-skipped-uncorroborated")
            {
                throw new Error("unreachable");
            }

            expect(report.pid).toBe(RECORDED_PID);
            expect(signaller.terminatedPids).toEqual([RECORDED_PID]);
            expect(signaller.killedPids).toEqual([]);
        });

        test("skips SIGKILL when the snapshot's heartbeat cannot be parsed as a timestamp", async () =>
        {
            writeRecordedPid();
            // Pid matches — the unparseable heartbeat is the only corroboration lapse in
            // play: a freshness judgement that cannot be made must lapse, never pass.
            writeSnapshot({ heartbeatAt: "not-a-timestamp" });

            const { stopper, signaller } = createStopper({ liveness: "always-alive" });

            const report = await stopper.stop({ timeoutOverrideMs: 60 });

            expect(report.outcome).toBe("kill-skipped-uncorroborated");

            if (report.outcome !== "kill-skipped-uncorroborated")
            {
                throw new Error("unreachable");
            }

            expect(report.pid).toBe(RECORDED_PID);
            expect(signaller.terminatedPids).toEqual([RECORDED_PID]);
            expect(signaller.killedPids).toEqual([]);
        });

        slowTest("reports still-running when the process survives even SIGKILL, keeping the instance files in place", async () =>
        {
            writeRecordedPid();
            writeSnapshot();

            const { stopper, signaller } = createStopper({ liveness: "always-alive" });

            const report = await stopper.stop({ timeoutOverrideMs: 60 });

            expect(report.outcome).toBe("still-running");

            if (report.outcome !== "still-running")
            {
                throw new Error("unreachable");
            }

            expect(report.pid).toBe(RECORDED_PID);
            // The wait spans the graceful window plus the full post-SIGKILL grace period.
            expect(report.waitedMs).toBeGreaterThanOrEqual(2000);
            expect(report.waitedMs).toBeLessThan(5000);
            expect(signaller.killedPids).toEqual([RECORDED_PID]);
            // A survivor is still the running server — its record must not be swept from under it.
            expect(existsSync(pidFilePath())).toBe(true);
            expect(existsSync(statusFilePath())).toBe(true);
        }, 10_000);

        test("reports unsignallable with the SIGKILL error's reason when the escalation signal itself cannot be delivered", async () =>
        {
            writeRecordedPid();
            writeSnapshot();

            const { stopper, signaller } = createStopper({
                liveness: "always-alive",
                killThrows: new Error("EPERM: not permitted to send SIGKILL to pid 424242"),
            });

            const report = await stopper.stop({ timeoutOverrideMs: 60 });

            // The reason must be the SIGKILL failure's own message — pinning the
            // escalation's catch, not the SIGTERM one.
            expect(report).toEqual({
                outcome: "unsignallable",
                pid: RECORDED_PID,
                reason: "EPERM: not permitted to send SIGKILL to pid 424242",
            });
            expect(signaller.terminatedPids).toEqual([RECORDED_PID]);
            expect(signaller.killedPids).toEqual([RECORDED_PID]);
        });
    });

    describe("liveness is polled against the pid, never the files", () =>
    {
        test("keeps polling the recorded pid and still reports stopped when both instance files vanish mid-wait", async () =>
        {
            writeRecordedPid();
            writeSnapshot();

            const { stopper, signaller } = createStopper({ liveness: "always-alive" });

            const stopPromise = stopper.stop({ timeoutOverrideMs: 10_000 });

            // Let a few liveness polls elapse, then delete the record from under the
            // wait — exactly what the dying server itself does after its HTTP drain.
            await Bun.sleep(400);
            const probesBeforeDeletion = signaller.alivenessCheckedPids.length;

            new ServerPidFile(tempBasePath).remove();
            new ServerStatusFile(tempBasePath).remove();
            expect(existsSync(pidFilePath())).toBe(false);
            expect(existsSync(statusFilePath())).toBe(false);

            signaller.markDead();

            const report = await stopPromise;

            expect(report.outcome).toBe("stopped");

            if (report.outcome !== "stopped")
            {
                throw new Error("unreachable");
            }

            expect(report.pid).toBe(RECORDED_PID);
            expect(report.forced).toBe(false);
            expect(signaller.killedPids).toEqual([]);
            // The verdict came from pid probes that continued after the files were gone —
            // file absence never entered the liveness judgement.
            expect(probesBeforeDeletion).toBeGreaterThanOrEqual(3);
            expect(signaller.alivenessCheckedPids.length).toBeGreaterThan(probesBeforeDeletion);
            expect(signaller.alivenessCheckedPids.every((probedPid) => probedPid === RECORDED_PID)).toBe(true);
        }, 10_000);
    });

    describe("wait budget resolution", () =>
    {
        test("an explicit timeout override takes precedence over the snapshot's self-reported shutdown budget", async () =>
        {
            writeRecordedPid();
            // The matching pid keeps the snapshot eligible as a budget source; the stale
            // heartbeat only withholds SIGKILL corroboration, so waitedMs isolates the
            // graceful window without the post-SIGKILL grace period on top.
            writeSnapshot({ resolvedShutdownTimeoutMs: 3_600_000, heartbeatAt: staleHeartbeatIso() });

            const { stopper } = createStopper({ liveness: "always-alive" });

            const report = await stopper.stop({ timeoutOverrideMs: 60 });

            expect(report.outcome).toBe("kill-skipped-uncorroborated");

            if (report.outcome !== "kill-skipped-uncorroborated")
            {
                throw new Error("unreachable");
            }

            // Were the snapshot's hour-long budget in charge the wait would blow this
            // test's timeout; the override must win outright, not merely cap the wait.
            expect(report.waitedMs).toBeLessThan(1000);
        }, 10_000);

        slowTest("without an override, the budget is the snapshot's resolvedShutdownTimeoutMs plus the shutdown-budget buffer", async () =>
        {
            writeRecordedPid();
            // Stale heartbeat for the same reason as above: waitedMs then measures the
            // graceful window alone, which IS the resolved budget.
            writeSnapshot({ resolvedShutdownTimeoutMs: 100, heartbeatAt: staleHeartbeatIso() });

            const { stopper } = createStopper({ liveness: "always-alive" });

            const report = await stopper.stop();

            expect(report.outcome).toBe("kill-skipped-uncorroborated");

            if (report.outcome !== "kill-skipped-uncorroborated")
            {
                throw new Error("unreachable");
            }

            // Real-time pin on the production SHUTDOWN_BUDGET_BUFFER_MS constant: the wait
            // must be the ~100ms self-reported budget plus the 5000ms buffer — nowhere
            // near the 35s no-snapshot fallback.
            expect(report.waitedMs).toBeGreaterThanOrEqual(5000);
            expect(report.waitedMs).toBeLessThanOrEqual(7000);
        }, 10_000);
    });
});
