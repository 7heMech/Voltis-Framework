import { EnvFileProbe } from "#voltis/modules/Console/Development/EnvFileProbe";
import type { EnvFileProbeOutcome } from "#voltis/modules/Console/Development/Types/EnvFileProbeOutcome";

type EnvFileProbeRead = {
    readonly applicationRoot: string;
    readonly probeEnvironment: Readonly<Record<string, string>>;
};

/**
 * An `EnvFileProbe` that starts no Bun: it answers each read with what
 * the test scripted for the environment the read was handed, and records
 * every read, so a case can check how many times the env files were
 * read, and with which variables. `voltis dev`'s environment builder
 * takes it where it takes a probe.
 */
export class ScriptedEnvFileProbe extends EnvFileProbe
{
    public static override readonly displayName: string = "ScriptedEnvFileProbe";

    /** Every read, in order. */
    public readonly reads: EnvFileProbeRead[] = [];

    public constructor(
        private readonly answerRead: (probeEnvironment: Readonly<Record<string, string>>) => EnvFileProbeOutcome
    )
    {
        super();
    }

    /** A probe that finds the env files set `values`, whatever it is handed. */
    public static readingValues(values: Readonly<Record<string, string>>): ScriptedEnvFileProbe
    {
        return new ScriptedEnvFileProbe(() =>
        {
            return { outcome: "read", values: new Map(Object.entries(values)) };
        });
    }

    /** A probe whose every read fails with `reason`. */
    public static failingWith(reason: string): ScriptedEnvFileProbe
    {
        return new ScriptedEnvFileProbe(() =>
        {
            return { outcome: "failed", reason: reason };
        });
    }

    public override async read(
        applicationRoot: string,
        probeEnvironment: Readonly<Record<string, string>>
    ): Promise<EnvFileProbeOutcome>
    {
        this.reads.push({ applicationRoot: applicationRoot, probeEnvironment: { ...probeEnvironment } });

        return this.answerRead(probeEnvironment);
    }
}
