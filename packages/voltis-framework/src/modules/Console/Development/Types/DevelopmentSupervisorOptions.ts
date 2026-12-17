import type { DevelopmentPidFile } from "#voltis/modules/Console/Development/DevelopmentPidFile";
import type { DevelopmentProcessSpawner } from "#voltis/modules/Console/Development/DevelopmentProcessSpawner";
import type { SourceChangeWatcher } from "#voltis/modules/Console/Development/SourceChangeWatcher";
import type { DevelopmentProcessEnvironmentOutcome } from "#voltis/modules/Console/Development/Types/DevelopmentProcessEnvironmentOutcome";
import type { DevelopmentSupervisorTimings } from "#voltis/modules/Console/Development/Types/DevelopmentSupervisorTimings";
import type { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import type { ProcessSignaller } from "#voltis/modules/Server/Instance/ProcessSignaller";
import type { ServerPidFile } from "#voltis/modules/Server/Instance/ServerPidFile";
import type { ServerStatusFile } from "#voltis/modules/Server/Instance/ServerStatusFile";
import type { BrowserReloadMarker } from "#voltis/modules/View/Assets/BrowserReloadMarker";

export type DevelopmentSupervisorOptions = {
    readonly basePath: string;

    /** The absolute path of the entry file the server is started from. */
    readonly entryPath: string;

    /**
     * The command line that runs the Vite development server, or `null`
     * for an application with no front end, which runs the server alone.
     */
    readonly viteCommandLine: readonly string[] | null;

    /** Where the supervisor's own lines are written. The two processes it starts write to the terminal themselves. */
    readonly io: ConsoleIo;

    /**
     * The environment the server and Vite are started with, built once as
     * `dev` starts, and how it was built.
     */
    readonly processEnvironment: DevelopmentProcessEnvironmentOutcome;

    readonly spawner?: DevelopmentProcessSpawner;
    readonly watcher?: SourceChangeWatcher;
    readonly signaller?: ProcessSignaller;
    readonly pidFile?: DevelopmentPidFile;
    readonly serverPidFile?: ServerPidFile;
    readonly serverStatusFile?: ServerStatusFile;
    readonly reloadMarker?: BrowserReloadMarker;

    /**
     * Shorter windows and waits, for a test. Each one left out keeps its
     * default, and `dev` itself gives none.
     */
    readonly timings?: Partial<DevelopmentSupervisorTimings>;
};
