import { existsSync } from "node:fs";

import { Clock, Instant } from "voltis/datetime";

import { Command } from "@voltis/modules/Console/Command";
import type { BoxLine } from "@voltis/modules/Console/Io/BoxRenderer";
import { DetachedServerStopper } from "@voltis/modules/Console/ServerControl/DetachedServerStopper";
import { ServerCaptureLog } from "@voltis/modules/Console/ServerControl/ServerCaptureLog";
import { ServerControlCommand } from "@voltis/modules/Console/ServerControl/ServerControlCommand";
import { ServerHttpProbe } from "@voltis/modules/Console/ServerControl/ServerHttpProbe";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { ServerPidFile } from "@voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "@voltis/modules/Server/Instance/ServerStatusFile";
import type { ServerStatusSnapshot } from "@voltis/modules/Server/Instance/ServerStatusFile";

/**
 * Implements `voltis server:status` — read-only: it reports and never
 * mutates the instance files (`server:stop` owns cleanup).
 *
 * Three states, distinguished so an operator learns not just *whether*
 * the server runs but *how the last one ended*:
 *
 * - **running** — pid alive: full stats plus a live HTTP probe; exit 0.
 * - **stopped cleanly** — no instance files: a graceful shutdown
 *   removed them; exit 1.
 * - **exited uncleanly** — pid file present but the process is dead: a
 *   graceful stop would have cleaned up, so the last instance crashed
 *   or was force-killed. Forensics from its final snapshot; exit 1.
 *
 * The exit codes make it scriptable: 0 = serving, non-zero = not.
 */
export class ServerStatusCommand extends ServerControlCommand
{
    public static override readonly displayName: string = "ServerStatusCommand";

    public static readonly signature = defineSignature("server:status");

    public static readonly description = "Show whether the detached HTTP server is running, with live stats.";

    public async handle(): Promise<number>
    {
        await this.assertVoltisAppRoot();

        const pidFile = new ServerPidFile(this.context.basePath);
        const statusFile = new ServerStatusFile(this.context.basePath);
        const recordedPid = pidFile.read();

        if (recordedPid === null)
        {
            return this.renderStoppedCleanly(pidFile, statusFile);
        }

        const snapshot = statusFile.read();

        if (new ProcessSignaller().isAlive(recordedPid) === false)
        {
            return this.renderUncleanExit(recordedPid, snapshot);
        }

        return this.renderRunning(recordedPid, snapshot);
    }

    private renderStoppedCleanly(pidFile: ServerPidFile, statusFile: ServerStatusFile): number
    {
        this.io.comment("Server is not running.");

        // A malformed pid file or an orphaned status file is leftover
        // state worth pointing at — but sweeping it is stop's job.
        if (existsSync(pidFile.path) === true || existsSync(statusFile.path) === true)
        {
            this.io.commandHint("bun voltis server:stop", { lead: "Stale instance files remain — clean up with" });
        }

        return Command.FAILURE;
    }

    private renderUncleanExit(recordedPid: number, snapshot: ServerStatusSnapshot | null): number
    {
        this.io.warn(`Server is not running — the instance lock names pid ${recordedPid}, which is dead.`);
        this.io.comment(
            "A graceful shutdown removes its instance files, so the last instance exited " +
            "uncleanly — it crashed or was force-killed."
        );

        if (snapshot !== null && snapshot.pid === recordedPid)
        {
            // Snapshot strings are file contents — sanitised at the echo
            // like every other value that originated outside the process.
            this.io.newline();
            this.io.comment(`Started: ${this.io.sanitise(snapshot.startedAt)}`);
            this.io.comment(`Last heartbeat: ${this.describeAge(snapshot.heartbeatAt)}`);
            this.io.comment(`Requests served by then: ${snapshot.requestsServed}`);

            for (const logFilePath of snapshot.logFiles)
            {
                this.io.comment(`Log: ${this.io.sanitise(logFilePath)}`);
            }
        }

        this.io.comment(`Console capture: ${new ServerCaptureLog(this.context.basePath).path}`);
        this.io.newline();
        this.io.commandHint("bun voltis server:stop", { lead: "Clean up the stale files with" });

        return Command.FAILURE;
    }

    private async renderRunning(recordedPid: number, snapshot: ServerStatusSnapshot | null): Promise<number>
    {
        if (snapshot === null || snapshot.pid !== recordedPid)
        {
            this.io.success(`Server is running — pid ${recordedPid}.`);
            this.io.warn(
                "Status details are unavailable — the status file is missing or does not match the running pid."
            );

            return Command.SUCCESS;
        }

        const probeResult = await new ServerHttpProbe().probe(snapshot.url);
        const heartbeatAgeMs = this.ageMsOf(snapshot.heartbeatAt);

        // Snapshot strings are file contents — sanitised at the echo like
        // every other value that originated outside the process. The
        // probe reason embeds the file-sourced url, so it is included.
        const statusLines: BoxLine[] = [
            { label: "Status", value: `running — pid ${recordedPid}` },
            { label: "App", value: `${this.io.sanitise(snapshot.appName)} (${this.io.sanitise(snapshot.environment)})` },
            { label: "Address", value: this.io.sanitise(snapshot.url) },
            { label: "HTTP", value: probeResult.outcome === "responded"
                ? `responding (${probeResult.statusCode}, ${probeResult.latencyMs}ms)`
                : `unreachable — ${this.io.sanitise(probeResult.reason)}` },
            { label: "Uptime", value: this.describeUptime(snapshot.startedAt) },
            { label: "Requests", value: `${snapshot.requestsServed} served, ${snapshot.activeRequests} active` },
            { label: "Heartbeat", value: this.describeAge(snapshot.heartbeatAt) },
            { label: "Entry", value: this.io.sanitise(snapshot.entry) },
        ];

        for (const logFilePath of snapshot.logFiles)
        {
            statusLines.push({ label: "Log", value: this.io.sanitise(logFilePath) });
        }

        this.io.newline();
        this.io.box("Voltis Server", statusLines);
        this.io.newline();

        if (heartbeatAgeMs !== null
            && heartbeatAgeMs > DetachedServerStopper.HEARTBEAT_FRESHNESS_WINDOW_MS)
        {
            this.io.warn(
                "The status heartbeat is stale — the stats above may be out of date " +
                "(the process is alive but may be wedged)."
            );
        }
        else if (heartbeatAgeMs !== null
            && heartbeatAgeMs < -DetachedServerStopper.HEARTBEAT_FRESHNESS_WINDOW_MS)
        {
            this.io.warn(
                "The status heartbeat is timestamped in the future — the host clock has stepped " +
                "back since it was written, or the status file has been edited; the stats above " +
                "cannot be trusted as fresh."
            );
        }

        if (probeResult.outcome === "unreachable")
        {
            this.io.warn("The process is alive but the HTTP probe could not reach it — investigate.");
        }

        return Command.SUCCESS;
    }

    private describeUptime(startedAtIso: string): string
    {
        const uptimeMs = this.ageMsOf(startedAtIso);

        if (uptimeMs === null)
        {
            return "unknown";
        }

        const totalSeconds = Math.max(0, Math.floor(uptimeMs / 1000));
        const days = Math.floor(totalSeconds / 86_400);
        const hours = Math.floor((totalSeconds % 86_400) / 3_600);
        const minutes = Math.floor((totalSeconds % 3_600) / 60);
        const seconds = totalSeconds % 60;

        if (days > 0)
        {
            return `${days}d ${hours}h ${minutes}m`;
        }

        if (hours > 0)
        {
            return `${hours}h ${minutes}m`;
        }

        if (minutes > 0)
        {
            return `${minutes}m ${seconds}s`;
        }

        return `${seconds}s`;
    }

    private describeAge(timestampIso: string): string
    {
        const ageMs = this.ageMsOf(timestampIso);

        if (ageMs === null)
        {
            return "unknown";
        }

        const ageSeconds = Math.round(ageMs / 1000);

        // A future timestamp renders honestly rather than clamping to a
        // reassuring "0s ago", and carries an inline marker because it is
        // never a normal display — even a small skew means the clock
        // moved since the write. Sub-second skew still rounds to zero.
        if (ageSeconds < 0)
        {
            return `${Math.abs(ageSeconds)}s in the future (Warning: clock moved)`;
        }

        return `${ageSeconds}s ago`;
    }

    /**
     * Milliseconds elapsed since the snapshot timestamp, or `null` when
     * it does not parse — snapshot contents are user-writable and never
     * trusted to be well-formed.
     */
    private ageMsOf(timestampIso: string): number | null
    {
        const parsedTimestamp = Instant.tryFromIso(timestampIso);

        if (parsedTimestamp.ok === false)
        {
            return null;
        }

        return Clock.now().toEpochMilliseconds() - parsedTimestamp.value.toEpochMilliseconds();
    }
}
