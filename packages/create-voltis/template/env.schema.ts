import { defineEnvSchema } from 'voltis/config';

export const envSchema = defineEnvSchema({
    APP_NAME: {
        type: 'string',
        default: '{{applicationName}}',
    },
    APP_ENV: {
        type: 'enum',
        values: ['development', 'production', 'test'] as const,
        default: 'development',
    },
    APP_DEBUG: {
        type: 'boolean',
        default: false,
    },
    APP_HOSTNAME: {
        type: 'string',
        default: '127.0.0.1',
    },
    APP_PORT: {
        type: 'number',
        default: 3000,
    },
    APP_URL: {
        type: 'string',
        default: 'http://127.0.0.1:3000',
    },
    APP_TIMEZONE: {
        type: 'string',
        default: 'UTC',
    },
    APP_LOCALE: {
        type: 'string',
        default: 'en-GB',
    },

    // Graceful shutdown — consumed by config/app.ts (`app.shutdown.*`).
    // The HTTP drain value is one shared window for ALL in-flight requests
    // collectively to finish (ms; 0 disables the window); the timeout is
    // the overall force-exit ceiling for the whole shutdown sequence (ms).
    APP_SHUTDOWN_HTTP_DRAIN_TIMEOUT_MS: {
        type: 'number',
        optional: true,
    },
    APP_SHUTDOWN_TIMEOUT_MS: {
        type: 'number',
        optional: true,
    },

    // HTTP — trusted reverse proxies / load balancers (X-Forwarded-*).
    // Empty (the default) trusts none: clientIp is the raw socket peer and
    // forwarded headers are ignored. A comma-separated list of IPs/CIDRs
    // trusts those proxies; '*' trusts the direct peer (network-isolated
    // load balancers only). Consumed by config/http.ts.
    TRUSTED_PROXIES:       { type: 'string', default: '' },
    TRUSTED_PROXY_HEADERS: { type: 'string', default: '' },
    // Trusted-hosts allowlist + advanced forwarded-header features (all opt-in).
    TRUSTED_HOSTS:           { type: 'string',  default: '' },
    TRUSTED_PROXY_FORWARDED: { type: 'boolean', default: false },
    TRUSTED_PROXY_PREFIX:    { type: 'boolean', default: false },
    TRUSTED_PROXY_REAL_IP:   { type: 'boolean', default: false },
    TRUSTED_PROXY_MAX_HOPS:  { type: 'number',  default: 0 },

    // HTTP — request-body size cap in bytes (default 16 MiB). Sets
    // Bun.serve's maxRequestBodySize transport ceiling (a fixed margin above
    // the largest limit) and is enforced per-request by the kernel; oversized
    // bodies are rejected with 413 before handlers or validation run.
    // Consumed by config/http.ts.
    HTTP_MAX_BODY_SIZE: { type: 'number', default: 16777216 },

    // HTTP — SSE heartbeat interval in milliseconds for response.eventStream()
    // (0 disables). Keep below the proxy's read timeout. Consumed by config/http.ts.
    HTTP_SSE_HEARTBEAT_MS: { type: 'number', default: 15000 },

    // Logging — minimum level for log output (overrides config/logging.ts default)
    LOG_LEVEL: {
        type: 'enum',
        values: ['silent', 'debug', 'info', 'notice', 'warn', 'error', 'fatal'] as const,
        default: 'info',
    },

    // Console — deployment-shaped defaults for CLI output and prompts
    CONSOLE_ANSI: {
        type: 'enum',
        values: ['auto', 'always', 'never'] as const,
        default: 'auto',
    },
    CONSOLE_INTERACTIVE: { type: 'boolean', default: true },
    CONSOLE_BANNER:      { type: 'boolean', default: true },

    // Hashing — password algorithm + pepper + per-host calibration
    APP_HASH_DRIVER: {
        type: 'enum',
        values: ['argon2id', 'bcrypt', 'scrypt', 'pbkdf2'] as const,
        default: 'argon2id',
    },
    APP_HASH_PEPPER:      { type: 'string',  optional: true },
    APP_HASH_CALIBRATE:   { type: 'boolean', default: false },
    APP_HASH_LEGACY_WARN: { type: 'boolean', default: true  },

    // Encryption — root key + previous keys (for rotation) + default cipher
    APP_KEY:           { type: 'string' },
    APP_PREVIOUS_KEYS: { type: 'string', default: '' },
    APP_CIPHER: {
        type: 'enum',
        values: ['aes-256-gcm', 'aes-128-gcm', 'chacha20-poly1305', 'aes-256-cbc'] as const,
        default: 'aes-256-gcm',
    },

    // Database — read by config/database.ts. All optional: the config file's
    // dev defaults cover a local Postgres on their own; production sets
    // DB_URL (cloud-style, wins over the discrete vars) or the discrete
    // vars, plus the TLS material for verify-ca / verify-full. A DB_SSL_*
    // combination that would silently do nothing fails the boot — see
    // DatabaseSsl.fromEnv() in config/database.ts.
    DB_URL:           { type: 'string', optional: true },
    DB_HOST:          { type: 'string', optional: true },
    DB_PORT:          { type: 'number', optional: true },
    DB_DATABASE:      { type: 'string', optional: true },
    DB_USERNAME:      { type: 'string', optional: true },
    DB_PASSWORD:      { type: 'string', optional: true },
    DB_SSL_MODE: {
        type: 'enum',
        values: ['disable', 'require', 'verify-ca', 'verify-full'] as const,
        optional: true,
    },
    DB_SSL_CA:        { type: 'string', optional: true, allowEmpty: false },
    DB_SSL_CA_PATH:   { type: 'string', optional: true, allowEmpty: false },
    DB_SSL_CERT:      { type: 'string', optional: true, allowEmpty: false },
    DB_SSL_CERT_PATH: { type: 'string', optional: true, allowEmpty: false },
    DB_SSL_KEY:       { type: 'string', optional: true, allowEmpty: false },
    DB_SSL_KEY_PATH:  { type: 'string', optional: true, allowEmpty: false },

    // Queue — read by config/queue.ts: the connection a job goes on when
    // nothing names one. 'sync' runs jobs inside the process that queues them.
    QUEUE_CONNECTION: { type: 'string', default: 'sync' },

    // Mail — read by config/mail.ts. MAIL_MAILER is the mailer a send uses
    // when nothing names one: 'log' writes each mail to the app's log and
    // sends nothing, 'smtp' sends through the mail server below. A blank
    // mailer, host, login or sender fails the boot rather than standing for
    // "none".
    MAIL_MAILER:       { type: 'string',  default: 'log', allowEmpty: false },
    MAIL_HOST:         { type: 'string',  optional: true, allowEmpty: false },
    MAIL_PORT:         { type: 'number',  optional: true },
    MAIL_USERNAME:     { type: 'string',  optional: true, allowEmpty: false },
    MAIL_PASSWORD:     { type: 'string',  optional: true, allowEmpty: false },
    MAIL_ENCRYPTION: {
        type: 'enum',
        values: ['starttls', 'tls', 'none'] as const,
        default: 'starttls',
    },
    MAIL_FROM_ADDRESS: { type: 'string',  optional: true, allowEmpty: false },
    MAIL_FROM_NAME:    { type: 'string',  optional: true, allowEmpty: false },

    // Whether a record of each mail's outcome is kept in the database. It
    // needs a database, and the table `bun voltis mail:install-table` creates.
    MAIL_HISTORY_ENABLED: { type: 'boolean', default: false },
});
