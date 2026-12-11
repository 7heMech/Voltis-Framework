import { describe, expect, test } from "bun:test";

import { Duration } from "#voltis/modules/DateTime/Duration";
import { Backoff } from "#voltis/modules/Job/Backoff";
import type { MailConfigShape } from "#voltis/modules/Mail/Config/MailConfig";
import { MailEncryption } from "#voltis/modules/Mail/Enums/MailEncryption";
import { MailSettings } from "#voltis/modules/Mail/MailSettings";
import type { SmtpMailerSettings } from "#voltis/modules/Mail/Types/MailerSettings";

/**
 * `config/mail.ts` as the module reads it: each setting an app left out
 * at its default, every duration in milliseconds, and the host a message
 * id is made on when no sender is known. The drivers, the queue and the
 * history all read these, so a default that moved here moves everywhere.
 */

/**
 * The smallest config the module accepts: a default mailer, and one SMTP
 * mailer with only its host set, so every other setting takes its default.
 */
const MINIMAL_CONFIG: MailConfigShape = {
    default: "smtp",
    mailers: {
        smtp: { driver: "smtp", host: "smtp.example.test" },
    },
};

/** The settings of the SMTP mailer named `mailerName`, failing loud when it is not one. */
function smtpSettingsOf(settings: MailSettings, mailerName: string): SmtpMailerSettings
{
    const mailerSettings = settings.mailers.get(mailerName);

    if (mailerSettings?.driver !== "smtp")
    {
        throw new Error(`The mailer '${mailerName}' was not read as an SMTP mailer.`);
    }

    return mailerSettings;
}

describe("MailSettings — what an app gets for a setting it left out", () =>
{
    const settings = MailSettings.fromConfig(MINIMAL_CONFIG, null);

    test("an SMTP mailer submits on port 587 with STARTTLS, logs in as nobody, waits ten seconds to connect and for the greeting and thirty of silence, and keeps no connection open", () =>
    {
        expect(smtpSettingsOf(settings, "smtp")).toEqual({
            driver: "smtp",
            host: "smtp.example.test",
            port: 587,
            username: null,
            password: null,
            encryption: MailEncryption.StartTls,
            connectTimeoutMs: 10_000,
            greetingTimeoutMs: 10_000,
            idleTimeoutMs: 30_000,
            isPooled: false,
        });
    });

    test("there is no default sender, so a mail must name its own", () =>
    {
        expect(settings.defaultSender).toBeNull();
    });

    test("a queued mail goes on the default connection and queue, with one attempt and the queue's own backoff", () =>
    {
        expect(settings.queueConnectionName).toBeNull();
        expect(settings.queueName).toBeNull();
        expect(settings.queuedMaxAttempts).toBe(1);
        expect(settings.queuedBackoff).toBeNull();
    });

    test("the history is off, on the default connection, in mail_history, kept thirty days, pruned on the default queue connection", () =>
    {
        expect(settings.isHistoryEnabled).toBe(false);
        expect(settings.historyConnectionName).toBeNull();
        expect(settings.historyTableName).toBe("mail_history");
        expect(settings.historyRetentionMs).toBe(30 * 24 * 60 * 60 * 1000);
        expect(settings.historyPruneQueueConnectionName).toBeNull();
    });
});

describe("MailSettings — what an app wrote", () =>
{
    const backoff = Backoff.fixed(Duration.ofMinutes(2));
    const settings = MailSettings.fromConfig({
        default: "second",
        from: { address: "  hello@example.test ", name: "Example" },
        mailers: {
            first: { driver: "log" },
            second: {
                driver: "smtp",
                host: "smtp.example.test",
                port: 465,
                username: "mailer",
                password: "the-password",
                encryption: MailEncryption.Tls,
                connectTimeout: Duration.ofMilliseconds(1_500),
                greetingTimeout: Duration.ofSeconds(2),
                idleTimeout: Duration.ofMinutes(1),
                pool: true,
            },
        },
        queue: { connection: "database", queue: "mail", maxAttempts: 4, backoff: backoff },
        history: {
            enabled: true,
            connection: "reporting",
            table: "sent_mail",
            retention: Duration.ofDays(7),
            prune: { queueConnection: "maintenance" },
        },
    }, "https://app.example.test");

    test("the default mailer's name is kept, and the mailers are listed in the order written", () =>
    {
        expect(settings.defaultMailerName).toBe("second");
        expect(settings.mailerNames()).toEqual(["first", "second"]);
        expect(settings.mailers.get("first")).toEqual({ driver: "log" });
    });

    test("an SMTP mailer's own values replace each default, with each duration read as milliseconds", () =>
    {
        expect(smtpSettingsOf(settings, "second")).toEqual({
            driver: "smtp",
            host: "smtp.example.test",
            port: 465,
            username: "mailer",
            password: "the-password",
            encryption: MailEncryption.Tls,
            connectTimeoutMs: 1_500,
            greetingTimeoutMs: 2_000,
            idleTimeoutMs: 60_000,
            isPooled: true,
        });
    });

    test("the default sender is checked as every address is, so white space around it is gone", () =>
    {
        expect(settings.defaultSender).toEqual({ address: "hello@example.test", name: "Example" });
    });

    test("the queue block and the history block are read as written, the retention as milliseconds", () =>
    {
        expect(settings.queueConnectionName).toBe("database");
        expect(settings.queueName).toBe("mail");
        expect(settings.queuedMaxAttempts).toBe(4);
        expect(settings.queuedBackoff).toBe(backoff);
        expect(settings.isHistoryEnabled).toBe(true);
        expect(settings.historyConnectionName).toBe("reporting");
        expect(settings.historyTableName).toBe("sent_mail");
        expect(settings.historyRetentionMs).toBe(7 * 24 * 60 * 60 * 1000);
        expect(settings.historyPruneQueueConnectionName).toBe("maintenance");
    });

    test("a sender with no name has a null name, never an empty one", () =>
    {
        const withoutName = MailSettings.fromConfig({ ...MINIMAL_CONFIG, from: { address: "hello@example.test" } }, null);

        expect(withoutName.defaultSender).toEqual({ address: "hello@example.test", name: null });
    });

    test("a duration from another copy of the framework, read by its methods alone, is taken as milliseconds", () =>
    {
        const foreignDuration = {
            hasCalendarUnits: function(): boolean
            {
                return false;
            },
            toMilliseconds: function(): number
            {
                return 2_500;
            },
        };
        const withForeignDuration = MailSettings.fromConfig({
            default: "smtp",
            mailers: { smtp: { driver: "smtp", host: "smtp.example.test", connectTimeout: foreignDuration as unknown as Duration } },
        }, null);

        expect(smtpSettingsOf(withForeignDuration, "smtp").connectTimeoutMs).toBe(2_500);
    });
});

describe("MailSettings — the host a message id is made on when no sender is known", () =>
{
    test.each([
        ["a plain address", "https://app.example.test", "app.example.test"],
        ["an address with a port, which a message id cannot end with", "https://app.example.test:8443", "app.example.test"],
        ["an address with a path and a query", "https://app.example.test/base/path?x=1", "app.example.test"],
        ["an address with a login in it, which is left out", "https://user:pass@app.example.test", "app.example.test"],
        ["an IPv4 address", "http://127.0.0.1:8080", "127.0.0.1"],
        ["a host in upper case, which a URL lowers", "https://APP.Example.TEST", "app.example.test"],
    ])("%s gives its host name", (_label, applicationUrl, expectedHost) =>
    {
        expect(MailSettings.fromConfig(MINIMAL_CONFIG, applicationUrl).applicationHost).toBe(expectedHost);
    });

    test.each([
        ["no app.url", null],
        ["an IPv6 address, whose brackets a message id cannot hold", "http://[::1]:8080"],
        ["text that is not a URL", "not a url"],
        ["an empty app.url", ""],
        ["a URL with no host", "file:///srv/app"],
    ])("%s gives localhost", (_label, applicationUrl) =>
    {
        expect(MailSettings.fromConfig(MINIMAL_CONFIG, applicationUrl).applicationHost).toBe("localhost");
    });

    test("a host name outside ASCII is the punycode a URL makes of it, which a message id can hold", () =>
    {
        const host = MailSettings.fromConfig(MINIMAL_CONFIG, "https://b\u00FCcher.example.test").applicationHost;

        expect(host).toBe("xn--bcher-kva.example.test");
    });
});
