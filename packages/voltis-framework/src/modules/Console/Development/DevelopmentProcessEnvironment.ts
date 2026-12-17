import { EnvReader } from "#voltis/modules/Config/Env/EnvReader";
import { EnvFileProbe } from "#voltis/modules/Console/Development/EnvFileProbe";
import type { DevelopmentProcessEnvironmentOutcome } from "#voltis/modules/Console/Development/Types/DevelopmentProcessEnvironmentOutcome";
import type { DevelopmentProcessEnvironmentOptions } from "#voltis/modules/Console/Development/Types/DevelopmentProcessEnvironmentOptions";
import type { EnvFileProbeOutcome } from "#voltis/modules/Console/Development/Types/EnvFileProbeOutcome";

/**
 * The environment `voltis dev` starts the server and the Vite development
 * server with: its own, less the values Bun read into it from the
 * application's env files as `dev` started.
 *
 * A process Bun starts reads the env files in its folder for itself, but
 * sets only the variables its environment does not already hold. A
 * server handed `dev`'s whole environment would hold the values the
 * files had when `dev` started, so a change to `.env` would restart it
 * with the values it had before. Left out of its environment, those
 * variables are read from the files afresh by each server `dev` starts.
 *
 * Which values came from the files is asked of Bun ({@link EnvFileProbe}).
 * A variable is left out when the files set it to the value `dev` holds.
 * One set in the shell to a value of its own is kept, so it still wins
 * over the files, as it does for any process Bun starts. The files are
 * read with no other variable set, so a value that names another
 * variable (`DATA_PATH=${HOME}/data`) reads differently there: it is
 * kept, with the value it had when `dev` started.
 *
 * Bun picks the `.env.<mode>` files it reads by `NODE_ENV`, and reads
 * `.env.development` when it is not set. When `dev`'s environment holds a
 * `NODE_ENV` other than any the files set, the shell set it, and the
 * files are read again with it, as Bun read them for `dev`.
 */
export class DevelopmentProcessEnvironment
{
    public static readonly displayName: string = "DevelopmentProcessEnvironment";

    /** The variable whose value names the `.env.<mode>` files Bun reads. */
    private static readonly MODE_VARIABLE: string = "NODE_ENV";

    private readonly probe: EnvFileProbe;

    public constructor(private readonly options: DevelopmentProcessEnvironmentOptions)
    {
        this.probe = options.probe ?? new EnvFileProbe();
    }

    /**
     * `dev`'s own environment with the values it holds from the env files
     * left out, or, when the files could not be read, its own environment
     * as it is, with the reason.
     */
    public async build(): Promise<DevelopmentProcessEnvironmentOutcome>
    {
        const ownEnvironment = this.options.ownEnvironment ?? new EnvReader().readAll();
        const envFileRead = await this.readEnvFileValues(ownEnvironment);

        if (envFileRead.outcome === "failed")
        {
            return { outcome: "env-files-unread", environment: ownEnvironment, reason: envFileRead.reason };
        }

        return {
            outcome: "env-files-read",
            environment: DevelopmentProcessEnvironment.leaveOutEnvFileValues(ownEnvironment, envFileRead.values),
        };
    }

    /**
     * The variables `ownEnvironment` holds, less each one the env files
     * set to the same value. Built with `Object.fromEntries`, which writes
     * each variable as an own property, so one named `__proto__` is kept
     * like any other.
     */
    private static leaveOutEnvFileValues(
        ownEnvironment: Readonly<Record<string, string>>,
        envFileValues: ReadonlyMap<string, string>
    ): Readonly<Record<string, string>>
    {
        const keptVariables = Object.entries(ownEnvironment).filter(([variableName, value]) =>
        {
            return envFileValues.get(variableName) !== value;
        });

        return Object.fromEntries(keptVariables);
    }

    /**
     * The values the env files set, read as Bun read them for `dev`: with
     * no `NODE_ENV`, unless `dev` holds one the files did not set, which
     * the shell set before Bun read them.
     */
    private async readEnvFileValues(ownEnvironment: Readonly<Record<string, string>>): Promise<EnvFileProbeOutcome>
    {
        const modeVariable = DevelopmentProcessEnvironment.MODE_VARIABLE;
        const readWithoutMode = await this.probe.read(this.options.applicationRoot, {});
        const ownMode = Object.hasOwn(ownEnvironment, modeVariable) ? ownEnvironment[modeVariable] : undefined;

        if (readWithoutMode.outcome === "failed" || ownMode === undefined || readWithoutMode.values.get(modeVariable) === ownMode)
        {
            return readWithoutMode;
        }

        return await this.probe.read(this.options.applicationRoot, { [modeVariable]: ownMode });
    }
}
