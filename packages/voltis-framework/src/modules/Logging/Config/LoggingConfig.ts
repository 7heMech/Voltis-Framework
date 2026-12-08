import type { LogLevelInput } from "@voltis/modules/Logging/LogLevel";

import type { IanaTimeZone } from "voltis/datetime";

export type LoggingFormatName = "pretty" | "json";

export type ConsoleTransportConfig = {
    readonly driver: "console";
    readonly level?: LogLevelInput;
    readonly format?: LoggingFormatName;
    readonly bubble?: boolean;
    /**
     * Controls the timestamp format in the console when `format` is `'pretty'`.
     * Ignored when `format` is `'json'` (JSON always uses ISO 8601).
     *
     * - `'human'` (default) — `YYYY-MM-DD HH:mm:ss`, easy to read in a terminal.
     * - `'iso'` — full ISO 8601, e.g. `2026-05-01T09:42:24.884Z`. Use when
     *   piping stdout to a log aggregator that parses the timestamp string.
     */
    readonly timestampFormat?: "human" | "iso";
};

export type FileTransportConfig = {
    readonly driver: "file";
    readonly path: string;
    readonly level?: LogLevelInput;
    readonly format?: LoggingFormatName;
    readonly bubble?: boolean;
};

export type RotatingFileTransportConfig = {
    readonly driver: "rotating-file";
    readonly path: string;
    readonly level?: LogLevelInput;
    readonly format?: LoggingFormatName;
    readonly bubble?: boolean;
    readonly rotation: {
        /**
         * Defaults to `'daily'` when omitted.
         */
        readonly strategy?: "daily" | "size";
        /**
         * Required when `strategy === 'size'`. Number of bytes the live file
         * may reach before rotation.
         */
        readonly maxBytes?: number;
        /**
         * Number of archives to keep. Strategy-specific defaults apply when
         * omitted (14 daily archives; 5 size archives). Set to `0` to disable
         * pruning entirely and keep every archive.
         */
        readonly maxFiles?: number;
    };
};

export type NullTransportConfig = {
    readonly driver: "null";
};

export type LoggingTransportConfig =
    | ConsoleTransportConfig
    | FileTransportConfig
    | RotatingFileTransportConfig
    | NullTransportConfig;

export type LoggingChannelConfig = {
    readonly name: string;
    readonly level?: LogLevelInput;
};

export type LoggingProcessorsConfig = {
    readonly introspection?: boolean;
    readonly memory?: boolean;
    readonly env?: boolean;
    readonly requestId?: boolean;

    /**
     * Adds the id of the user a signed-in request acts as to every
     * record logged while it runs, and the id of the user behind them
     * while signed in as another user. On unless set to `false`.
     */
    readonly userId?: boolean;
    readonly timestamp?: boolean;
};

export type LoggingFrameworkConfig = {
    /**
     * Optional minimum level for every framework-owned channel
     * (Application, Kernel, HTTP, Router, Container, Server). Useful for
     * silencing framework noise in production while keeping userland channels
     * verbose.
     */
    readonly level?: LogLevelInput;
};

export type LoggingQueueConfig = {
    readonly maxSize: number;
};

export type LoggingMaskingFieldsConfig = {
    /**
     * A field is hidden when its name is one of these, compared without
     * regard to case and with every `_` and `-` left out, so `api_key`
     * also names `apiKey` and `API-KEY`. Left out, the framework's own
     * list applies (`LogSecretMasker.DEFAULT_NAMED_FIELDS`).
     */
    readonly named?: readonly string[];
    /**
     * A field is hidden when its name contains one of these words,
     * compared the same way: the stricter rule. Left out, the framework's
     * own list applies (`LogSecretMasker.DEFAULT_FIELDS_CONTAINING`).
     */
    readonly containing?: readonly string[];
};

export type LoggingMaskingConfig = {
    /** Whether a record's secrets are hidden before it reaches any transport. On when left out. */
    readonly enabled?: boolean;
    /** The field names whose values are hidden, at any depth of a record. */
    readonly fields?: LoggingMaskingFieldsConfig;
    /**
     * Whether the secrets written inside text are replaced too: a
     * password in an address, a `name=value` or JSON pair with a hidden
     * field's name, a credential header's line, and a `Bearer` or `Basic`
     * credential. On when left out.
     */
    readonly hideSecretsInText?: boolean;
};

export type LoggingRequestsConfig = {
    readonly enabled: boolean;
    /**
     * Paths `RequestLoggingMiddleware` leaves out of the request log. An
     * entry is a whole path, such as `'/health'`, matched against
     * `request.path` exactly, or a folder followed by `/*`, such as
     * `'/build/*'`, which matches every path under that folder. No other
     * pattern is read: an entry that does not start with `/`, or that
     * holds a `*` anywhere but as that final `/*`, fails the boot.
     */
    readonly exclude?: readonly string[];
    /**
     * When `true`, the remote socket IP address is included in every request
     * log record as `ip`. Defaults to `false`.
     *
     * This is the raw socket address as seen by the server. When the app runs
     * behind a load balancer or reverse proxy the value will be the proxy's IP,
     * not the originating client IP. Trusted-proxy / X-Forwarded-For support
     * is a future feature.
     */
    readonly includeIp?: boolean;
};

export type LoggingConfigShape = {
    readonly level: LogLevelInput;
    /**
     * Channel name used for root {@link Logger} convenience methods (`info()`,
     * `warn()`, and `log()` after config load). Phase 1 bootstrap uses
     * `'Voltis'` until {@link LoggerConfigurator.apply} runs.
     */
    readonly default: string;
    /**
     * IANA zone used to render human-readable timestamps in the pretty
     * console formatter (e.g. `2026-05-01 09:42:24`). Defaults to `'UTC'`
     * when omitted.
     *
     * Typed as `IanaTimeZone` (the canonical-IANA-name brand from
     * `voltis/datetime`) so the contract is visible to TypeScript-strict
     * callers — an arbitrary string literal needs an explicit
     * `'Europe/London' as IanaTimeZone` cast. Whatever does arrive here
     * is still re-validated at boot by `LoggerConfigurator` to catch
     * runtime misconfiguration (env-driven values, casts of unknown
     * strings).
     *
     * Deliberately independent of `app.timezone` — logs are operational
     * data and almost always want UTC regardless of the app's business
     * timezone. Distributed systems, log aggregators (Datadog, Loki,
     * Splunk, ELK), and DST-free reasoning all rely on UTC log timestamps.
     *
     * JSON-formatted transports always render timestamps as full ISO 8601
     * with `Z` suffix regardless of this setting — that wire format is
     * what aggregators parse, and changing it would break them.
     */
    readonly timestampZone?: IanaTimeZone;
    readonly channels: readonly LoggingChannelConfig[];
    readonly framework?: LoggingFrameworkConfig;
    readonly transports: readonly LoggingTransportConfig[];
    readonly processors?: LoggingProcessorsConfig;
    readonly queue?: LoggingQueueConfig;
    readonly requests?: LoggingRequestsConfig;
    readonly masking?: LoggingMaskingConfig;
};
