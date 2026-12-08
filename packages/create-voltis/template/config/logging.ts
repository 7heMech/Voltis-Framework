import { env } from 'voltis/config';
import type { ApplicationEnvironment } from 'voltis/config';
import type { IanaTimeZone } from 'voltis/datetime';
import type { LogLevelInput, LoggingConfigShape } from 'voltis/logging';

const environment = env<ApplicationEnvironment>('APP_ENV', 'development');
const isDevelopment = environment === 'development';

/**
 * The defaults below mirror env.schema.ts so `loggingConfig` is always fully
 * typed even when LOG_LEVEL is missing. The schema remains the source of
 * truth — change defaults there first and keep these in sync.
 */
export const loggingConfig: LoggingConfigShape = {
    /**
     * In dev, default to debug so all verbose framework + app output surfaces.
     * In prod, default to info unless LOG_LEVEL overrides it via the schema.
     */
    level: env<LogLevelInput>('LOG_LEVEL', isDevelopment ? 'debug' : 'info'),

    default: 'app',

    /**
     * IANA zone for human-readable timestamps in the pretty console formatter
     * (e.g. `2026-05-01 09:42:24`). Defaults to 'UTC'.
     *
     * STRONGLY RECOMMENDED: leave this as 'UTC' in production. Distributed
     * systems, log aggregators (Datadog, Loki, Splunk, ELK), and DST-free
     * reasoning all depend on UTC log timestamps. Switching to a local zone
     * creates ambiguous repeated hours during DST autumn transitions and
     * makes cross-server correlation harder.
     *
     * Override locally during development if you want logs in your wall-clock
     * time (e.g. 'Europe/London'). Deliberately independent of `app.timezone`
     * because logs are operational data, not business data — they should not
     * follow the app's business timezone.
     *
     * JSON-formatted transports always render timestamps as full ISO 8601 in
     * UTC regardless of this setting (the wire format aggregators parse).
     */
    timestampZone: 'UTC' as IanaTimeZone,

    /**
     * Only userland channels belong here. The framework's own channels
     * (Application, Kernel, Console, HTTP, Router, Container, Server,
     * Encryption, Hashing, Database, Queue, Events, Session, View, Mail and
     * Auth) are reserved — declaring one here will throw a LoggerError on
     * boot.
     *
     * Each channel accepts an optional `level` override that takes precedence
     * over the global minimum for that channel only. Omit to inherit the global
     * minimum. Priority: channel level → framework level → global level.
     *   { name: 'Billing', level: 'debug' }  — more verbose than global
     *   { name: 'Analytics', level: 'warn' } — quieter than global
     */
    channels: [
        { name: 'app' },
    ],

    /**
     * Optional: lower verbosity for all framework-internal channels as a group.
     * Omit to inherit the global level above. Useful in production to reduce
     * framework noise while keeping application logs verbose.
     */
    framework: {
        // level: 'warn',
    },

    /**
     * Both environments get console + file output. The difference is format:
     * dev uses a human-readable pretty console; prod uses JSON on both
     * transports so stdout and the log file are both machine-parseable by
     * log aggregators (Datadog, Loki, Elasticsearch, …).
     */
    transports: isDevelopment
        ? [
            { driver: 'console', format: 'pretty' },
            {
                driver: 'rotating-file',
                path: 'storage/logs/app.log',
                rotation: { strategy: 'daily', maxFiles: 7 },
                format: 'json',
            },
        ]
        : [
            { driver: 'console', format: 'json' },
            {
                driver: 'rotating-file',
                path: 'storage/logs/app.log',
                rotation: { strategy: 'daily', maxFiles: 30 },
                format: 'json',
            },
        ],

    processors: {
        /**
         * Attaches the file, line, and function name where each log call
         * originated. Useful for debugging, but costs a stack trace per record.
         * Recommended: enable locally only when hunting a specific log origin.
         */
        introspection: false,

        /**
         * Attaches current RSS and heap usage to every record (extra.memory).
         * Costs one syscall per log call. Enable when diagnosing memory pressure.
         */
        memory: false,

        /**
         * Attaches the current APP_ENV value to every record (extra.env).
         * Helps distinguish records from different environments in shared
         * aggregators (e.g. staging vs production logs in the same Datadog index).
         */
        env: true,

        /**
         * Attaches the request's id (request.id) to every record made while
         * an HTTP request is handled (extra.requestId), and a queue job's id
         * to every record its attempt makes. This is the only setting that
         * decides whether log records carry the id; whether a request HAS
         * an id, and whether clients are shown it, is the requestId block
         * of config/http.ts. Leave this on while that block shows the id
         * to clients, or a quoted id cannot be found in the logs.
         */
        requestId: true,

        /**
         * Attaches the id of the user a signed-in request acts as to every
         * record made while the request is handled (extra.userId), and, while
         * that user is signed in as another user, the id of the user behind
         * them (extra.impersonatorId). Ids only, never an address or a name.
         * A guest's records carry neither, and so do a job's and a console
         * command's. An id ties a record to a person, which matters to how
         * long logs are kept: set this to false to leave the ids out.
         */
        userId: true,

        /**
         * Attaches a high-resolution timestamp (performance.now()) to each
         * record in addition to the standard Date timestamp. Useful when you
         * need sub-millisecond ordering within a single process run.
         */
        timestamp: false,
    },

    /**
     * Hides secrets in every log record before it reaches any transport, so
     * a field logged by mistake, or an error a library threw with a
     * request's credentials on it, is never written. A hidden value is
     * written as [hidden]. Applies to a record's context and extra at any
     * depth, to an error's details and causes, and to the message.
     */
    masking: {
        // Turn off only where logs never leave a developer's own machine.
        enabled: true,

        fields: {
            /**
             * A field is hidden when its name is one of these. Names are
             * compared ignoring case, "_" and "-", so 'api_key' also hides
             * apiKey and API-KEY. Add your app's own secret field names.
             */
            named: [
                'token',
                'secret',
                'authorization',
                'proxy-authorization',
                'cookie',
                'set-cookie',
                'api_key',
                'x-api-key',
                'access_token',
                'refresh_token',
                'client_secret',
            ],

            /**
             * A field is hidden when its name contains one of these words.
             * This is the stricter rule: 'password' also hides newPassword,
             * password_confirmation and passwordChangedAt. Move a word here
             * from the list above to hide every field that mentions it:
             * 'token' would also hide resetToken, and tokenCount.
             */
            containing: ['password'],
        },

        /**
         * Also replaces secrets written inside text: the password in an
         * address (https://user:password@host, postgres://app:password@db),
         * the value of a name=value pair or a JSON pair whose name is hidden
         * above (?api_key=..., "token": "..."), what follows Authorization:,
         * Cookie: or Set-Cookie: on its line, and a Bearer or Basic credential.
         */
        hideSecretsInText: true,
    },

    /**
     * Internal async queue that decouples log call sites from transport I/O.
     * Records are enqueued synchronously and drained on the next event-loop
     * tick. Increase maxSize if your app produces large bursts of log output
     * under peak load; records exceeding the cap are dropped.
     */
    queue: { maxSize: 10_000 },

    /**
     * Controls automatic HTTP request logging via RequestLoggingMiddleware.
     * Each request is logged once on the HTTP channel with method, path,
     * status code, and duration. Level is chosen by status tier:
     *   < 400  → INFO
     *   4xx    → WARN
     *   5xx    → ERROR
     * Paths listed in exclude are skipped entirely (no log record produced).
     * An entry is a whole path, matched exactly, or a folder followed by /*,
     * which skips every path under that folder. No other pattern is read.
     *
     * '/build/*' leaves out the files of public/build/, the front-end build:
     * each browser fetches them once and keeps them, so their records say
     * little. The cost is that a 404 for a build file is left out too, such
     * as one for a file an old page still names after a new build replaced
     * it. Remove the entry to log them.
     */
    requests: { enabled: true, exclude: ['/health', '/ping', '/build/*'], includeIp: false },
};
