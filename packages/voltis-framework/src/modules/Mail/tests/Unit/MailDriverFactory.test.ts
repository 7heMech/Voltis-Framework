import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { LogMailDriver } from "@voltis/modules/Mail/Drivers/Log/LogMailDriver";
import { MailDriverFactory } from "@voltis/modules/Mail/Drivers/MailDriverFactory";
import { SmtpMailDriver } from "@voltis/modules/Mail/Drivers/Smtp/SmtpMailDriver";
import { MailSettings } from "@voltis/modules/Mail/MailSettings";
import type { MailerSettings } from "@voltis/modules/Mail/Types/MailerSettings";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { TestOutgoingMails } from "@voltis/modules/Testing/Internal/Mail/TestOutgoingMails";

/**
 * The one place that turns a mailer's settings into its driver. A mailer
 * whose settings name `log` must never get the driver that opens a
 * connection, and building a driver must reach no mail server: a driver
 * is built for a mailer the first time it sends, never at boot.
 */

let capture: { readonly transport: CapturingTransport; readonly restore: () => void };

/** The settings the module reads for each mailer of a config with a `log` mailer and an SMTP one. */
function mailerSettingsOf(mailerName: string): MailerSettings
{
    const settings = MailSettings.fromConfig({
        default: "written",
        mailers: {
            written: { driver: "log" },
            // A port of the documentation range's address that nothing answers on.
            delivered: { driver: "smtp", host: "192.0.2.1", port: 2525 },
        },
    }, null);
    const mailerSettings = settings.mailers.get(mailerName);

    if (mailerSettings === undefined)
    {
        throw new Error(`The config declares no mailer '${mailerName}'.`);
    }

    return mailerSettings;
}

beforeEach(() =>
{
    capture = installCapturingLogger();
});

afterEach(() =>
{
    capture.restore();
});

describe("MailDriverFactory", () =>
{
    test("a mailer whose driver is 'log' gets the log driver, built under the mailer's own name", async () =>
    {
        const driver = MailDriverFactory.create("written", mailerSettingsOf("written"));

        await driver.send(TestOutgoingMails.of());
        await flushTestLogger();

        expect(driver).toBeInstanceOf(LogMailDriver);
        expect(capture.transport.records().map((record) => record.message))
            .toContain("The 'written' mailer wrote a mail to the log, and sent nothing: its driver is 'log'.");
    });

    test("a mailer whose driver is 'smtp' gets the SMTP driver, and building it opens no connection", async () =>
    {
        const driver = MailDriverFactory.create("delivered", mailerSettingsOf("delivered"));

        expect(driver).toBeInstanceOf(SmtpMailDriver);
        // Closing a driver that never sent has no connection to wait for.
        await driver.close();
    });

    test("each call builds a driver of its own, so replacing one mailer's driver leaves another's alone", () =>
    {
        const first = MailDriverFactory.create("written", mailerSettingsOf("written"));
        const second = MailDriverFactory.create("written", mailerSettingsOf("written"));

        expect(first).not.toBe(second);
    });
});
