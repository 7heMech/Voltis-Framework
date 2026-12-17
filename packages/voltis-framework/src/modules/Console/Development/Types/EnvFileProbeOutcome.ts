/** What asking Bun for the values an application's env files set came to. */
export type EnvFileProbeOutcome =
    | {
        readonly outcome: "read";

        /** Each variable the env files set, with the value Bun read for it. */
        readonly values: ReadonlyMap<string, string>;
    }
    | {
        readonly outcome: "failed";

        /** Why, as a sentence for the terminal. It holds no value from the files. */
        readonly reason: string;
    };
