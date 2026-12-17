import type { EnvFileProbe } from "#voltis/modules/Console/Development/EnvFileProbe";

export type DevelopmentProcessEnvironmentOptions = {
    readonly applicationRoot: string;

    /** `dev`'s own environment. Left out, it is read from the process. */
    readonly ownEnvironment?: Readonly<Record<string, string>>;

    readonly probe?: EnvFileProbe;
};
