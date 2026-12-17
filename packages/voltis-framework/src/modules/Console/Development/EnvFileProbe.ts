import type { EnvFileProbeOutcome } from "#voltis/modules/Console/Development/Types/EnvFileProbeOutcome";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { DangerousJsonKeyError } from "#voltis/modules/Utilities/PrototypeSafeJson/Errors/DangerousJsonKeyError";
import { PrototypeSafeJson } from "#voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";

/**
 * Asks Bun which variables an application's env files set, and the value
 * of each. It starts Bun in the application's root with only the
 * variables it is handed, and has it write out every variable it then
 * holds: any it was not handed came from the files Bun read there
 * (`.env`, `.env.local`, `.env.development` and the others Bun's rules
 * name for the `NODE_ENV` it was handed). Bun reads the files as it
 * reads them for any process, quoting, `export` lines and expansion
 * included, so nothing here parses an env file.
 *
 * The values travel through a pipe and stay in memory. None is written
 * to the terminal, not even in a failure's reason.
 */
export class EnvFileProbe
{
    public static readonly displayName: string = "EnvFileProbe";

    /**
     * How long Bun may take to start, read the files and write them out
     * before it is killed. It takes a few tens of milliseconds.
     */
    public static readonly DEFAULT_TIMEOUT_MS: number = 10_000;

    /** The script the started Bun runs: it writes every variable it holds, as one JSON object. */
    private static readonly PRINT_ENVIRONMENT_SCRIPT: string = "process.stdout.write(JSON.stringify(process.env))";

    public constructor(
        private readonly bunExecutablePath: string = process.execPath,
        private readonly timeoutMs: number = EnvFileProbe.DEFAULT_TIMEOUT_MS
    ) {}

    /**
     * The values the env files in `applicationRoot` set, read by a Bun
     * started there with `probeEnvironment` and no other variable. A
     * variable it was handed is not one of them, unless the started
     * process holds another value for it. A Bun that cannot be started,
     * that exits with a code other than 0, that is still running after
     * the timeout, or that writes anything but an object whose values
     * are all text, is reported as a failure, with the reason.
     */
    public async read(
        applicationRoot: string,
        probeEnvironment: Readonly<Record<string, string>>
    ): Promise<EnvFileProbeOutcome>
    {
        const startedAtMs = performance.now();
        let subprocess: Bun.Subprocess<"ignore", "pipe", "ignore">;

        try
        {
            subprocess = Bun.spawn([this.bunExecutablePath, "-e", EnvFileProbe.PRINT_ENVIRONMENT_SCRIPT], {
                cwd: applicationRoot,
                env: { ...probeEnvironment },
                stdin: "ignore",
                stdout: "pipe",
                stderr: "ignore",
                timeout: this.timeoutMs,
                killSignal: "SIGKILL",
            });
        }
        catch (spawnError)
        {
            return EnvFileProbe.failed(`Bun could not be started: ${ThrownValueDescriber.messageOf(spawnError)}`);
        }

        const [standardOutput] = await Promise.all([subprocess.stdout.text(), subprocess.exited]);

        if (subprocess.signalCode !== null)
        {
            return performance.now() - startedAtMs >= this.timeoutMs
                ? EnvFileProbe.failed(`Bun was still running after ${this.timeoutMs} ms, and was stopped`)
                : EnvFileProbe.failed(`Bun was ended by ${subprocess.signalCode}`);
        }

        if (subprocess.exitCode !== 0)
        {
            return EnvFileProbe.failed(`Bun exited with code ${subprocess.exitCode ?? "unknown"}`);
        }

        return EnvFileProbe.readValues(standardOutput, probeEnvironment);
    }

    private static failed(reason: string): EnvFileProbeOutcome
    {
        return { outcome: "failed", reason: reason };
    }

    /**
     * The variables Bun wrote, less the ones it was handed and kept.
     * The text it wrote is never quoted in a reason: it holds the
     * files' values, secrets among them.
     */
    private static readValues(
        standardOutput: string,
        probeEnvironment: Readonly<Record<string, string>>
    ): EnvFileProbeOutcome
    {
        let written: unknown;

        try
        {
            written = PrototypeSafeJson.parse<unknown>(standardOutput);
        }
        catch (parseError)
        {
            return parseError instanceof DangerousJsonKeyError
                ? EnvFileProbe.failed("an env file sets a variable whose name, such as __proto__, cannot be carried safely")
                : EnvFileProbe.failed("Bun wrote something other than its variables as JSON");
        }

        if (typeof written !== "object" || written === null || Array.isArray(written))
        {
            return EnvFileProbe.failed("Bun wrote something other than an object of variables");
        }

        const values = new Map<string, string>();

        for (const [variableName, value] of Object.entries(written))
        {
            if (typeof value !== "string")
            {
                return EnvFileProbe.failed(`Bun wrote the variable '${variableName}' as something other than text`);
            }

            if (Object.hasOwn(probeEnvironment, variableName) && probeEnvironment[variableName] === value)
            {
                continue;
            }

            values.set(variableName, value);
        }

        return { outcome: "read", values: values };
    }
}
