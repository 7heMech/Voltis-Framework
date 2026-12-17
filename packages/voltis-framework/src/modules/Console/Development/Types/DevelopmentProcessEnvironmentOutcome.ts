/** The environment `voltis dev` starts its processes with, and how it was made. */
export type DevelopmentProcessEnvironmentOutcome =
    | {
        /** The env files were read, and the values `dev` holds from them are left out. */
        readonly outcome: "env-files-read";
        readonly environment: Readonly<Record<string, string>>;
    }
    | {
        /**
         * The env files could not be read, so `dev`'s own environment is
         * used as it is, the values it read from them as it started
         * included.
         */
        readonly outcome: "env-files-unread";
        readonly environment: Readonly<Record<string, string>>;

        /** Why the files could not be read, as a sentence for the terminal. */
        readonly reason: string;
    };
