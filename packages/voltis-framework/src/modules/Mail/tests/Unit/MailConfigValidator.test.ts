import { describe, expect, test } from "bun:test";

import { Duration } from "#voltis/modules/DateTime/Duration";
import { Backoff } from "#voltis/modules/Job/Backoff";
import type { MailConfigShape, SmtpMailerConfig } from "#voltis/modules/Mail/Config/MailConfig";
import { MailEncryption } from "#voltis/modules/Mail/Enums/MailEncryption";
import { MailConfigInvalidError } from "#voltis/modules/Mail/Errors/MailConfigInvalidError";
import { MailHistorySchemaSql } from "#voltis/modules/Mail/History/MailHistorySchemaSql";
import { MailConfigValidator } from "#voltis/modules/Mail/Internal/MailConfigValidator";
import { MailValueDomain } from "#voltis/modules/Mail/Internal/MailValueDomain";
import { QueueValueDomain } from "#voltis/modules/Queue/Internal/QueueValueDomain";

/**
 * The boot check of `config/mail.ts`. A mistake there must fail the boot
 * with the exact key it sits under, never surface later as a failure on
 * the first mail an app sends. And no refusal may repeat the value it
 * refuses: a password written under the wrong key would otherwise reach
 * the log through the error that reports it.
 */

/** A secret no refusal's message may ever hold, whichever key it was written under. */
const SECRET: string = "s3cret-pass-never-shown";

/** The longest table name whose indexes still fit in the 63 bytes Postgres keeps of a name. */
const LONGEST_TABLE_NAME_BYTES: number = 63 - MailHistorySchemaSql.LONGEST_INDEX_SUFFIX_BYTES;

const VALID_SMTP_MAILER: SmtpMailerConfig = { driver: "smtp", host: "smtp.example.test" };

/** A config the validator passes, with `overrides` over it, each top-level key replacing the default's. */
function configWith(overrides: Record<string, unknown> = {}): MailConfigShape
{
    return {
        default: "smtp",
        mailers: { smtp: VALID_SMTP_MAILER, log: { driver: "log" } },
        ...overrides,
    } as MailConfigShape;
}

/** A config whose one SMTP mailer has `settings` over the valid ones. */
function configWithSmtp(settings: Record<string, unknown>): MailConfigShape
{
    return configWith({ mailers: { smtp: { ...VALID_SMTP_MAILER, ...settings } } });
}

/** The refusal `mailConfig` is given, failing loud when it is passed or refused with another error. */
function refusalOf(mailConfig: MailConfigShape): MailConfigInvalidError
{
    try
    {
        MailConfigValidator.validate(mailConfig);
    }
    catch (validationError)
    {
        if (validationError instanceof MailConfigInvalidError)
        {
            return validationError;
        }

        throw validationError;
    }

    throw new Error("The config was passed, and a refusal was expected.");
}

describe("MailConfigValidator — a config it passes", () =>
{
    test("the least an app can write: one mailer and a default that names it", () =>
    {
        expect(() => MailConfigValidator.validate({ default: "log", mailers: { log: { driver: "log" } } })).not.toThrow();
    });

    test("every setting written out at a value inside its domain", () =>
    {
        expect(() => MailConfigValidator.validate({
            default: "smtp",
            from: { address: "hello@example.test", name: "Example" },
            mailers: {
                smtp: {
                    driver: "smtp",
                    host: "smtp.example.test",
                    port: 465,
                    username: "mailer",
                    password: SECRET,
                    encryption: MailEncryption.Tls,
                    connectTimeout: Duration.ofSeconds(5),
                    greetingTimeout: Duration.ofSeconds(5),
                    idleTimeout: Duration.ofSeconds(20),
                    pool: true,
                },
                log: { driver: "log" },
            },
            queue: { connection: "database", queue: "mail", maxAttempts: 3, backoff: Backoff.fixed(Duration.ofMinutes(1)) },
            history: {
                enabled: true,
                connection: "primary",
                table: "mail_history",
                retention: Duration.ofDays(30),
                prune: { queueConnection: "database" },
            },
        })).not.toThrow();
    });

    test("null where a setting takes it: no login, no sender's name, and the default connection, queue and prune connection", () =>
    {
        expect(() => MailConfigValidator.validate(configWith({
            from: { address: "hello@example.test", name: null },
            mailers: { smtp: { ...VALID_SMTP_MAILER, username: null, password: null } },
            queue: { connection: null, queue: null },
            history: { connection: null, prune: { queueConnection: null } },
        }))).not.toThrow();
    });
});

describe("MailConfigValidator — mail.mailers and mail.default", () =>
{
    test.each([
        ["null", null],
        ["an array", [{ driver: "log" }]],
        ["text", "log"],
        ["an object with no mailer in it", {}],
    ])("mail.mailers as %s is refused under mail.mailers", (_label, mailers) =>
    {
        const refusal = refusalOf(configWith({ mailers: mailers }));

        expect(refusal.configKeyPath).toBe("mail.mailers");
        expect(refusal.message).toContain("at least one mailer");
    });

    test("a default that names no declared mailer is refused under mail.default, listing the mailers there are", () =>
    {
        const refusal = refusalOf(configWith({ default: "postmark" }));

        expect(refusal.configKeyPath).toBe("mail.default");
        expect(refusal.message).toContain("smtp, log");
        expect(refusal.message).not.toContain("postmark");
    });

    test.each([
        ["a number", 1],
        ["missing", undefined],
        ["a name every object inherits, which is not a mailer the config declares", "toString"],
        ["__proto__, which every object answers to and no config declares", "__proto__"],
    ])("a default that is %s is refused under mail.default", (_label, defaultMailer) =>
    {
        expect(refusalOf(configWith({ default: defaultMailer })).configKeyPath).toBe("mail.default");
    });

    test.each([
        ["an unknown driver", { driver: "sendmail" }],
        ["no driver", { host: "smtp.example.test" }],
        ["null in place of the mailer", null],
        ["text in place of the mailer", "smtp"],
    ])("a mailer with %s is refused under its own driver key, naming the drivers mail has", (_label, mailer) =>
    {
        const refusal = refusalOf(configWith({ default: "broken", mailers: { broken: mailer } }));

        expect(refusal.configKeyPath).toBe("mail.mailers.broken.driver");
        expect(refusal.message).toContain("'smtp' or 'log'");
    });

    test("a log mailer is passed whatever else is written beside its driver, since it reads nothing else", () =>
    {
        expect(() => MailConfigValidator.validate(configWith({ default: "log", mailers: { log: { driver: "log", host: 5 } } }))).not.toThrow();
    });
});

describe("MailConfigValidator — an SMTP mailer", () =>
{
    test.each([
        ["missing", undefined],
        ["empty", ""],
        ["white space alone", "   "],
        ["holding a space", "smtp example.test"],
        ["holding a tab", "smtp\texample.test"],
        ["holding a line break", "smtp.example.test\nbcc.example.test"],
        ["a number", 127],
    ])("a host that is %s is refused under host", (_label, host) =>
    {
        expect(refusalOf(configWithSmtp({ host: host })).configKeyPath).toBe("mail.mailers.smtp.host");
    });

    test.each([
        ["zero", 0],
        ["negative", -1],
        ["one above the highest port", 65_536],
        ["a fraction", 587.5],
        ["not a number at all", Number.NaN],
        ["infinite", Number.POSITIVE_INFINITY],
        ["past where whole numbers stay exact", 1e21],
        ["text", "587"],
    ])("a port that is %s is refused under port, naming the range", (_label, port) =>
    {
        const refusal = refusalOf(configWithSmtp({ port: port }));

        expect(refusal.configKeyPath).toBe("mail.mailers.smtp.port");
        expect(refusal.message).toContain("from 1 to 65535");
    });

    test("the lowest and the highest port are passed", () =>
    {
        expect(() => MailConfigValidator.validate(configWithSmtp({ port: 1 }))).not.toThrow();
        expect(() => MailConfigValidator.validate(configWithSmtp({ port: 65_535 }))).not.toThrow();
    });

    test.each([
        ["username", ""],
        ["username", 42],
        ["password", ""],
        ["password", 42],
    ])("a %s that is not filled text is refused under its own key", (settingName, value) =>
    {
        const login = settingName === "password" ? { username: "mailer", password: value } : { username: value };

        expect(refusalOf(configWithSmtp(login)).configKeyPath).toBe(`mail.mailers.smtp.${settingName}`);
    });

    test("a password with no username is refused under username, since a login needs both", () =>
    {
        const refusal = refusalOf(configWithSmtp({ password: SECRET }));

        expect(refusal.configKeyPath).toBe("mail.mailers.smtp.username");
        expect(refusal.message).toContain("must be set when a password is");
        expect(refusal.message).not.toContain(SECRET);
    });

    test("a username with no password is passed: some servers take a login of a name alone", () =>
    {
        expect(() => MailConfigValidator.validate(configWithSmtp({ username: "mailer" }))).not.toThrow();
    });

    test.each([
        ["ssl"],
        ["TLS"],
        [true],
    ])("an encryption of %p is refused under encryption, naming the three there are", (encryption) =>
    {
        const refusal = refusalOf(configWithSmtp({ encryption: encryption }));

        expect(refusal.configKeyPath).toBe("mail.mailers.smtp.encryption");
        expect(refusal.message).toContain("'starttls', 'tls' or 'none'");
    });

    test("each of the three encryptions is passed", () =>
    {
        for (const encryption of [MailEncryption.StartTls, MailEncryption.Tls, MailEncryption.None])
        {
            expect(() => MailConfigValidator.validate(configWithSmtp({ encryption: encryption }))).not.toThrow();
        }
    });

    describe.each(["connectTimeout", "greetingTimeout", "idleTimeout"])("its %s", (settingName) =>
    {
        test.each([
            ["zero", Duration.ofMilliseconds(0)],
            ["negative", Duration.ofMilliseconds(-1)],
            ["a month, which has no fixed length", Duration.ofMonths(1)],
            ["one millisecond longer than a timer can run", Duration.ofMilliseconds(MailValueDomain.MAXIMUM_TIMER_WINDOW_MS + 1)],
            ["a bare number of milliseconds", 10_000],
            ["text", "10s"],
        ])("as %s is refused under its own key", (_label, duration) =>
        {
            const refusal = refusalOf(configWithSmtp({ [settingName]: duration }));

            expect(refusal.configKeyPath).toBe(`mail.mailers.smtp.${settingName}`);
            expect(refusal.message).toContain("no longer than a timer can run");
        });

        test("as one millisecond, and as the longest a timer can run, is passed", () =>
        {
            expect(() => MailConfigValidator.validate(configWithSmtp({ [settingName]: Duration.ofMilliseconds(1) }))).not.toThrow();
            expect(() => MailConfigValidator.validate(configWithSmtp({
                [settingName]: Duration.ofMilliseconds(MailValueDomain.MAXIMUM_TIMER_WINDOW_MS),
            }))).not.toThrow();
        });
    });

    test("a pool that is not true or false is refused under pool", () =>
    {
        expect(refusalOf(configWithSmtp({ pool: "yes" })).configKeyPath).toBe("mail.mailers.smtp.pool");
        expect(refusalOf(configWithSmtp({ pool: 1 })).configKeyPath).toBe("mail.mailers.smtp.pool");
    });

    test("the first mailer that is wrong is the one named, when a later one is wrong too", () =>
    {
        const refusal = refusalOf(configWith({
            default: "first",
            mailers: { first: { driver: "smtp", host: "" }, second: { driver: "smtp", host: "ok.example.test", port: 0 } },
        }));

        expect(refusal.configKeyPath).toBe("mail.mailers.first.host");
    });
});

describe("MailConfigValidator — mail.from", () =>
{
    test.each([
        ["an address with no @", { address: "not-an-address" }],
        ["an address holding a line break", { address: "hello@example.test\nBcc: other@example.test" }],
        ["an address that is not text", { address: 5 }],
        ["no address at all", { name: "Example" }],
        ["a name that is not text", { address: "hello@example.test", name: 5 }],
        ["null in place of the sender", null],
    ])("a sender with %s is refused under mail.from", (_label, sender) =>
    {
        const refusal = refusalOf(configWith({ from: sender }));

        expect(refusal.configKeyPath).toBe("mail.from");
        expect(refusal.message).toContain("must hold an address mail can be sent from");
    });

    test("a config with no sender is passed: a mail then names its own", () =>
    {
        expect(() => MailConfigValidator.validate(configWith())).not.toThrow();
    });
});

describe("MailConfigValidator — mail.queue", () =>
{
    test.each([
        ["empty", ""],
        ["white space alone", "  "],
        ["a number", 5],
    ])("a connection that is %s is refused under mail.queue.connection", (_label, connection) =>
    {
        expect(refusalOf(configWith({ queue: { connection: connection } })).configKeyPath).toBe("mail.queue.connection");
    });

    test.each([
        ["the framework's own queue", QueueValueDomain.INTERNAL_QUEUE_NAME],
        ["empty", ""],
        ["holding a space", "mail queue"],
        ["holding a comma", "mail,other"],
        ["holding a zero-width space", "mail\u200Bqueue"],
        ["a number", 5],
    ])("a queue that is %s is refused under mail.queue.queue", (_label, queue) =>
    {
        const refusal = refusalOf(configWith({ queue: { queue: queue } }));

        expect(refusal.configKeyPath).toBe("mail.queue.queue");
        expect(refusal.message).toContain("Or null, for the default queue.");
    });

    test.each([
        ["zero", 0],
        ["a fraction", 1.5],
        ["one above the most the queue counts", QueueValueDomain.MAXIMUM_ATTEMPTS + 1],
        ["text", "3"],
    ])("a maxAttempts that is %s is refused under mail.queue.maxAttempts", (_label, maxAttempts) =>
    {
        expect(refusalOf(configWith({ queue: { maxAttempts: maxAttempts } })).configKeyPath).toBe("mail.queue.maxAttempts");
    });

    test("one attempt, and the most the queue counts, are passed", () =>
    {
        expect(() => MailConfigValidator.validate(configWith({ queue: { maxAttempts: 1 } }))).not.toThrow();
        expect(() => MailConfigValidator.validate(configWith({ queue: { maxAttempts: QueueValueDomain.MAXIMUM_ATTEMPTS } }))).not.toThrow();
    });

    test.each([
        ["a bare Duration", Duration.ofMinutes(1)],
        ["an empty object", {}],
        ["a number of milliseconds", 60_000],
    ])("a backoff that is %s is refused under mail.queue.backoff", (_label, backoff) =>
    {
        expect(refusalOf(configWith({ queue: { backoff: backoff } })).configKeyPath).toBe("mail.queue.backoff");
    });
});

describe("MailConfigValidator — mail.history", () =>
{
    test("an enabled that is not true or false is refused under mail.history.enabled", () =>
    {
        expect(refusalOf(configWith({ history: { enabled: "true" } })).configKeyPath).toBe("mail.history.enabled");
    });

    test("an empty connection, and an empty prune connection, are each refused under their own key", () =>
    {
        expect(refusalOf(configWith({ history: { connection: "" } })).configKeyPath).toBe("mail.history.connection");
        expect(refusalOf(configWith({ history: { prune: { queueConnection: " " } } })).configKeyPath)
            .toBe("mail.history.prune.queueConnection");
    });

    test.each([
        ["starting with a digit", "1mail"],
        ["holding a hyphen", "mail-history"],
        ["holding a space", "mail history"],
        ["holding a quote and a statement", "mail\"; drop table users; --"],
        ["holding a letter outside ASCII", "mail_histori\u00E9"],
        ["empty", ""],
        ["a number", 5],
    ])("a table name %s is refused under mail.history.table as not a plain identifier", (_label, tableName) =>
    {
        const refusal = refusalOf(configWith({ history: { table: tableName } }));

        expect(refusal.configKeyPath).toBe("mail.history.table");
        expect(refusal.message).toContain("must be a plain identifier");
    });

    test("the longest table name its indexes leave room for is passed, and one byte more is refused, naming the limit", () =>
    {
        const longestName = "m".repeat(LONGEST_TABLE_NAME_BYTES);

        expect(() => MailConfigValidator.validate(configWith({ history: { table: longestName } }))).not.toThrow();

        const refusal = refusalOf(configWith({ history: { table: `${longestName}m` } }));

        expect(refusal.configKeyPath).toBe("mail.history.table");
        expect(refusal.message).toContain(`must be at most ${LONGEST_TABLE_NAME_BYTES} bytes long`);
    });

    test.each([
        ["zero", Duration.ofMilliseconds(0)],
        ["negative", Duration.ofDays(-1)],
        ["a month, which has no fixed length", Duration.ofMonths(1)],
        ["a number of days", 30],
    ])("a retention that is %s is refused under mail.history.retention", (_label, retention) =>
    {
        expect(refusalOf(configWith({ history: { retention: retention } })).configKeyPath).toBe("mail.history.retention");
    });

    test("a retention far longer than a timer can run is passed, since no timer waits for it", () =>
    {
        expect(() => MailConfigValidator.validate(configWith({ history: { retention: Duration.ofDays(3_650) } }))).not.toThrow();
    });
});

describe("MailConfigValidator — no refusal repeats the value it refuses", () =>
{
    test.each([
        ["mail.default", configWith({ default: SECRET })],
        ["a mailer's driver", configWith({ default: "broken", mailers: { broken: { driver: SECRET } } })],
        ["a host", configWithSmtp({ host: `${SECRET} with spaces` })],
        ["a port", configWithSmtp({ port: SECRET })],
        ["a username that is not text", configWithSmtp({ username: [SECRET] })],
        ["a password that is not text", configWithSmtp({ username: "mailer", password: [SECRET] })],
        ["a password with no username", configWithSmtp({ password: SECRET })],
        ["an encryption", configWithSmtp({ encryption: SECRET })],
        ["a timeout", configWithSmtp({ connectTimeout: SECRET })],
        ["a pool", configWithSmtp({ pool: SECRET })],
        ["the sender's address", configWith({ from: { address: SECRET } })],
        ["the sender's name", configWith({ from: { address: "hello@example.test", name: [SECRET] } })],
        ["the queue connection", configWith({ queue: { connection: [SECRET] } })],
        ["the queue", configWith({ queue: { queue: `${SECRET} queue` } })],
        ["the attempts", configWith({ queue: { maxAttempts: SECRET } })],
        ["the backoff", configWith({ queue: { backoff: SECRET } })],
        ["the history's switch", configWith({ history: { enabled: SECRET } })],
        ["the history's connection", configWith({ history: { connection: [SECRET] } })],
        ["the history's table", configWith({ history: { table: `${SECRET} table` } })],
        ["the history's retention", configWith({ history: { retention: SECRET } })],
        ["the prune's queue connection", configWith({ history: { prune: { queueConnection: [SECRET] } } })],
    ])("a secret written as %s is in neither the refusal's message nor its cause's", (_label, mailConfig) =>
    {
        const refusal = refusalOf(mailConfig);
        const cause: unknown = refusal.cause;

        expect(refusal.message).not.toContain(SECRET);
        expect(cause instanceof Error ? cause.message : "").not.toContain(SECRET);
    });
});
