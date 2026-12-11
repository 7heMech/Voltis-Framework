import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { JsonFormatter } from "#voltis/modules/Logging/Formatters/JsonFormatter";
import { InvalidMailClassReason } from "#voltis/modules/Mail/Enums/InvalidMailClassReason";
import { MailAttachmentProblem } from "#voltis/modules/Mail/Enums/MailAttachmentProblem";
import { MailContentProblem } from "#voltis/modules/Mail/Enums/MailContentProblem";
import { UnqueueableMailReason } from "#voltis/modules/Mail/Enums/UnqueueableMailReason";
import { InvalidMailAddressError } from "#voltis/modules/Mail/Errors/InvalidMailAddressError";
import { createWrittenTestLogRecord } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { InvalidMailClassError } from "#voltis/modules/Mail/Errors/InvalidMailClassError";
import { InvalidMailHeaderError } from "#voltis/modules/Mail/Errors/InvalidMailHeaderError";
import { InvalidMailQueueOptionError } from "#voltis/modules/Mail/Errors/InvalidMailQueueOptionError";
import { InvalidPlainTextValueError } from "#voltis/modules/Mail/Errors/InvalidPlainTextValueError";
import { MailAttachmentError } from "#voltis/modules/Mail/Errors/MailAttachmentError";
import { MailClosedError } from "#voltis/modules/Mail/Errors/MailClosedError";
import { MailConfigInvalidError } from "#voltis/modules/Mail/Errors/MailConfigInvalidError";
import { MailConfigMissingError } from "#voltis/modules/Mail/Errors/MailConfigMissingError";
import { MailContentError } from "#voltis/modules/Mail/Errors/MailContentError";
import { MailError } from "#voltis/modules/Mail/Errors/MailError";
import { MailHelperUnavailableError } from "#voltis/modules/Mail/Errors/MailHelperUnavailableError";
import { MailHistoryTableMismatchError } from "#voltis/modules/Mail/Errors/MailHistoryTableMismatchError";
import { MailHistoryTableMissingError } from "#voltis/modules/Mail/Errors/MailHistoryTableMissingError";
import { MailInTransactionError } from "#voltis/modules/Mail/Errors/MailInTransactionError";
import { MailQueueUnavailableError } from "#voltis/modules/Mail/Errors/MailQueueUnavailableError";
import { MailRejectedError } from "#voltis/modules/Mail/Errors/MailRejectedError";
import { MailTransportError } from "#voltis/modules/Mail/Errors/MailTransportError";
import { QueuedMailPayloadError } from "#voltis/modules/Mail/Errors/QueuedMailPayloadError";
import { UnknownMailerError } from "#voltis/modules/Mail/Errors/UnknownMailerError";
import { UnqueueableMailError } from "#voltis/modules/Mail/Errors/UnqueueableMailError";
import { TestTableInspections } from "#voltis/modules/Testing/Internal/Database/TestTableInspections";

/**
 * Every error the Mail module throws, as a catalogue: each extends
 * `MailError`, has a code of its own, a `displayName` and a `name` that
 * survive minification, and keeps the cause it was given. A failed mail's
 * reason is read from its error's code, and an application's handler
 * catches the family by `MailError`, so a code that changed or a class
 * that left the family would change behaviour with no compile error. The
 * scan of the errors folder means an error added without a row here
 * fails.
 */
const CAUSE = new Error("the cause");

const CATALOGUE: readonly (readonly [fileName: string, error: MailError, code: string])[] = [
    ["InvalidMailAddressError", new InvalidMailAddressError("to", "x", "it is not one.", { cause: CAUSE }), "mail-invalid-address"],
    ["InvalidMailClassError", new InvalidMailClassError("WelcomeMail", InvalidMailClassReason.Unscanned, { cause: CAUSE }), "mail-invalid-class"],
    ["InvalidMailHeaderError", new InvalidMailHeaderError("X-Header", "it cannot be written.", { cause: CAUSE }), "mail-invalid-header"],
    ["InvalidMailQueueOptionError", new InvalidMailQueueOptionError("The mail 'WelcomeMail'", "queue", "must be a name.", { cause: CAUSE }), "mail-queue-option-invalid"],
    ["InvalidPlainTextValueError", new InvalidPlainTextValueError(0, "an object", "Hello", { cause: CAUSE }), "mail-invalid-plain-text-value"],
    ["MailAttachmentError", new MailAttachmentError(MailAttachmentProblem.Missing, "The file is not there.", { cause: CAUSE }), "mail-attachment"],
    ["MailClosedError", new MailClosedError("The mail 'WelcomeMail'", { cause: CAUSE }), "mail-closed"],
    ["MailConfigInvalidError", new MailConfigInvalidError("mail.default", "must name a mailer.", { cause: CAUSE }), "mail-config-invalid"],
    ["MailConfigMissingError", new MailConfigMissingError("mail.default", { cause: CAUSE }), "mail-config-missing"],
    ["MailContentError", new MailContentError(MailContentProblem.NoBody, "The mail 'WelcomeMail'", "it has no body.", { cause: CAUSE }), "mail-content"],
    ["MailHelperUnavailableError", new MailHelperUnavailableError("route", "no route is known here.", { cause: CAUSE }), "mail-helper-unavailable"],
    ["MailHistoryTableMismatchError", new MailHistoryTableMismatchError(TestTableInspections.mismatched("mail_history", ["error"]), { cause: CAUSE }), "mail-history-table-mismatch"],
    ["MailHistoryTableMissingError", new MailHistoryTableMissingError("mail_history", { cause: CAUSE }), "mail-history-table-missing"],
    ["MailInTransactionError", new MailInTransactionError("The mail 'WelcomeMail'", "inside-transaction", { cause: CAUSE }), "mail-in-transaction"],
    ["MailQueueUnavailableError", new MailQueueUnavailableError("The mail 'WelcomeMail'", { cause: CAUSE }), "mail-queue-unavailable"],
    ["MailRejectedError", new MailRejectedError("smtp", ["ada@example.test"], 550, true, "No such user.", { cause: CAUSE }), "mail-rejected"],
    ["MailTransportError", new MailTransportError("smtp", "ECONNECTION", "It could not connect.", { cause: CAUSE }), "mail-transport"],
    ["QueuedMailPayloadError", new QueuedMailPayloadError("version", "is not one this framework reads.", { cause: CAUSE }), "mail-queued-payload-invalid"],
    ["UnknownMailerError", new UnknownMailerError("postmark", ["smtp", "log"], { cause: CAUSE }), "mail-unknown-mailer"],
    ["UnqueueableMailError", new UnqueueableMailError("An inline mail", UnqueueableMailReason.InlineHtmlBody, "it has an HTML body.", { cause: CAUSE }), "mail-unqueueable"],
];

/** The error classes in `Mail/Errors/`, by file name: every file but the family's base. */
function errorFilesInTheErrorsFolder(): readonly string[]
{
    return readdirSync(fileURLToPath(new URL("../../Errors/", import.meta.url)))
        .filter((fileName) => fileName.endsWith("Error.ts") && fileName !== "MailError.ts")
        .map((fileName) => fileName.slice(0, -".ts".length));
}

describe("the Mail module's errors", () =>
{
    test("every error in Mail/Errors/ has a row in the catalogue, and the folder holds nothing but errors", () =>
    {
        const everyFile = readdirSync(fileURLToPath(new URL("../../Errors/", import.meta.url)));

        expect([...errorFilesInTheErrorsFolder()].sort()).toEqual(CATALOGUE.map(([fileName]) => fileName).sort());
        expect(everyFile.filter((fileName) => fileName.endsWith("Error.ts") === false)).toEqual([]);
    });

    test.each(CATALOGUE)("%s extends MailError, with its code, a displayName and a name that match its file, and its cause", (fileName, error, code) =>
    {
        expect(error).toBeInstanceOf(MailError);
        expect(error).toBeInstanceOf(Error);
        expect(error.code).toBe(code);
        expect((error.constructor as unknown as { displayName: string }).displayName).toBe(fileName);
        expect(Object.hasOwn(error.constructor, "displayName")).toBe(true);
        expect(error.name).toBe(fileName);
        expect(error.cause).toBe(CAUSE);
    });

    test("every code is unique and begins mail-", () =>
    {
        const codes = CATALOGUE.map(([, , code]) => code);

        expect(new Set(codes).size).toBe(codes.length);
        expect(codes.every((code) => code.startsWith("mail-"))).toBe(true);
    });

    test("every error carries a message that is a sentence of its own, never an empty one", () =>
    {
        for (const [fileName, error] of CATALOGUE)
        {
            expect([fileName, error.message.trim().length > 10]).toEqual([fileName, true]);
        }
    });

    test("an error built with no cause has none", () =>
    {
        expect(new MailClosedError("The mail 'WelcomeMail'").cause).toBeUndefined();
        expect(new MailRejectedError("smtp", [], null, true, "Refused.").cause).toBeUndefined();
    });

    test("the family's base has a displayName of its own, so a handler mapped to it reads as MailError in a built app", () =>
    {
        expect(MailError.displayName).toBe("MailError");
    });
});

describe("the Mail module's errors — what each one carries for code that catches it", () =>
{
    test("a refused address carries its field and what was given, and its message holds the field alone", () =>
    {
        const refused = new InvalidMailAddressError("to", "attacker@evil.test\nBcc: x", "it holds a line break.");

        expect(refused.field).toBe("to");
        expect(refused.invalidAddress).toBe("attacker@evil.test\nBcc: x");
        expect(refused.message).not.toContain("evil.test");
    });

    test("a logged refused address names its field and never the address, which is personal data", () =>
    {
        const refused = new InvalidMailAddressError("to", "ada@example.test", "it is not one.");

        const line = new JsonFormatter().format(createWrittenTestLogRecord({ context: { error: refused } }));

        expect(line).not.toContain("ada@example.test");
        expect(JSON.parse(line).context.error.properties).toMatchObject({ field: "to" });
    });

    test("a refused class, attachment, content and unqueueable mail each carry the reason they were refused for", () =>
    {
        expect(new InvalidMailClassError("WelcomeMail", InvalidMailClassReason.Unexported).reason).toBe("unexported");
        expect(new MailAttachmentError(MailAttachmentProblem.ReachedThroughLink, "It is a link.").problem).toBe("reached-through-link");
        expect(new MailContentError(MailContentProblem.EmptySubject, "The mail 'WelcomeMail'", "its subject is empty.").problem).toBe("empty-subject");
        expect(new UnqueueableMailError("An inline mail", UnqueueableMailReason.InlineAttachments, "it has attachments.").reason).toBe("inline-attachments");
    });

    test("a config error carries the key, a queue option error the mail and the option, and a stored-data error the field", () =>
    {
        expect(new MailConfigMissingError("mail.mailers").missingKey).toBe("mail.mailers");
        expect(new MailConfigInvalidError("mail.default", "must name a mailer.").configKeyPath).toBe("mail.default");
        expect(new InvalidMailQueueOptionError("The mail 'WelcomeMail'", "delay", "must be a Duration.").option).toBe("delay");
        expect(new InvalidMailQueueOptionError("The mail 'WelcomeMail'", "delay", "must be a Duration.").mailName).toBe("The mail 'WelcomeMail'");
        expect(new QueuedMailPayloadError("mail.kind", "is neither.").field).toBe("mail.kind");
    });

    test("a transport error carries the mailer and the library's code, and an unknown mailer the names there are", () =>
    {
        const transport = new MailTransportError("smtp", "ETIMEDOUT", "It timed out.");
        const unknown = new UnknownMailerError("postmark", ["smtp", "log"]);

        expect([transport.mailerName, transport.transportCode]).toEqual(["smtp", "ETIMEDOUT"]);
        expect([unknown.mailerName, unknown.declaredMailerNames]).toEqual(["postmark", ["smtp", "log"]]);
        expect(unknown.message).toContain("config/mail.ts declares: smtp, log.");
        expect(new UnknownMailerError("postmark", []).message).toContain("config/mail.ts declares: (none).");
    });

    test("a history table error carries the table, and a mismatch its schema, what it is and the columns it lacks", () =>
    {
        const mismatch = new MailHistoryTableMismatchError(TestTableInspections.mismatched("sent_mail", ["attempts", "error"], { schemaName: "app", creationSchema: "app" }));

        expect(new MailHistoryTableMissingError("sent_mail").tableName).toBe("sent_mail");
        expect([mismatch.schemaName, mismatch.tableName, mismatch.relationKind, mismatch.missingColumns])
            .toEqual(["app", "sent_mail", "table", ["attempts", "error"]]);
        expect(mismatch.message).toBe(
            "The mail history cannot use 'app.sent_mail', which its table name 'sent_mail' reaches on the search path: " +
            "it is not in the shape the mail history needs, since it lacks the columns attempts, error. Nothing was " +
            "changed. Bring the table back to that shape, which 'bun voltis mail:install-table --print' shows, give the " +
            "mail history another table with the setting mail.history.table, or drop 'app.sent_mail' and run 'bun voltis " +
            "mail:install-table' again, which loses the rows it holds."
        );
    });

    test("a history table name that reaches a view is refused naming the view, with no columns and no advice to drop it", () =>
    {
        const refusal = new MailHistoryTableMismatchError(TestTableInspections.notATable("mail_history", "view"));

        expect([refusal.relationKind, refusal.missingColumns]).toEqual(["view", []]);
        expect(refusal.message).toContain("'public.mail_history', which its table name 'mail_history' reaches on the search path: it is a view, not a table.");
        expect(refusal.message).not.toContain("drop");
    });
});
