import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import { MailError } from "@voltis/modules/Mail/Errors/MailError";
import { MailRejectedError } from "@voltis/modules/Mail/Errors/MailRejectedError";
import { MailSentEvent } from "@voltis/modules/Mail/Events/MailSentEvent";
import { Mail } from "@voltis/modules/Mail/Mail";
import { MailManager } from "@voltis/modules/Mail/MailManager";
import { MailMessage } from "@voltis/modules/Mail/MailMessage";
import { MailView } from "@voltis/modules/Mail/MailView";
import * as mailBarrel from "@voltis/modules/Mail/main";
import type {
    EmbeddedContent,
    InlineMail,
    InvalidMailClassReason,
    LogMailerConfig,
    MailAddress,
    MailAddressInput,
    MailAttachmentOptions,
    MailAttachmentProblem,
    MailBytesAttachmentOptions,
    MailConfigShape,
    MailContentProblem,
    Mailer,
    MailerConfig,
    MailHeader,
    MailHeaders,
    MailHistoryConfig,
    MailHistoryStatus,
    MailHtmlBody,
    MailPreview,
    MailPreviewFile,
    MailQueueConfig,
    MailQueueOptions,
    MailRecipientLists,
    MailRecipients,
    MailSenderConfig,
    PendingMail,
    SentMail,
    SmtpMailerConfig,
    StyleDeclarations,
    StyleMap,
    UnqueueableMailReason,
} from "@voltis/modules/Mail/main";

/**
 * `voltis/mail`, the Mail module's public surface: the facade, the helper
 * and the manager a mail is sent through, the bases a mail class and a
 * mail view extend, the `text` tag, attachments, the two events, the
 * errors, and the types application code is written against. What
 * composes a mail, hands it to a mail server, queues it and records it
 * stays off the surface, so none of it, nor the library that speaks to
 * the mail server, becomes something an app depends on.
 */

describe("voltis/mail export surface", () =>
{
    test("the runtime surface is exactly the deliberate public API: additions and leaks both fail here", () =>
    {
        expect(Object.keys(mailBarrel).sort()).toEqual([
            "InvalidMailAddressError",
            "InvalidMailClassError",
            "InvalidMailHeaderError",
            "InvalidMailQueueOptionError",
            "InvalidPlainTextValueError",
            "Mail",
            "MailAttachment",
            "MailAttachmentError",
            "MailClosedError",
            "MailConfigInvalidError",
            "MailConfigMissingError",
            "MailContentError",
            "MailEncryption",
            "MailError",
            "MailFailedEvent",
            "MailFailureReason",
            "MailHelperUnavailableError",
            "MailHistoryTableMismatchError",
            "MailHistoryTableMissingError",
            "MailInTransactionError",
            "MailManager",
            "MailMessage",
            "MailQueueUnavailableError",
            "MailRejectedError",
            "MailSentEvent",
            "MailTransportError",
            "MailView",
            "QueuedMailPayloadError",
            "UnknownMailerError",
            "UnqueueableMailError",
            "mail",
            "text",
        ]);
    });

    test("the barrel re-exports the classes the framework uses: one identity, one prototype chain", () =>
    {
        expect(mailBarrel.Mail).toBe(Mail);
        expect(mailBarrel.MailManager).toBe(MailManager);
        expect(mailBarrel.MailMessage).toBe(MailMessage);
        expect(mailBarrel.MailView).toBe(MailView);
        expect(mailBarrel.MailError).toBe(MailError);
        expect(mailBarrel.MailRejectedError).toBe(MailRejectedError);
        expect(new mailBarrel.MailSentEvent("<id@example.test>", "smtp", null, { to: [], cc: [], bcc: [] }, "Subject")).toBeInstanceOf(FrameworkEvent);
        expect(new MailSentEvent("<id@example.test>", "smtp", null, { to: [], cc: [], bcc: [] }, "Subject")).toBeInstanceOf(mailBarrel.MailSentEvent);
    });

    test("every error the module throws is on the barrel, so an application can catch each by its class", () =>
    {
        const errorsFolder = fileURLToPath(new URL("../../Errors/", import.meta.url));
        const errorNames = [...new Bun.Glob("*Error.ts").scanSync({ cwd: errorsFolder, onlyFiles: true, dot: false, followSymlinks: false })]
            .map((fileName) => fileName.slice(0, -".ts".length))
            .sort();

        // Guards the guard: a scan that found no error would agree with any barrel.
        expect(errorNames.length).toBeGreaterThan(15);
        expect(errorNames.filter((errorName) => errorName in mailBarrel === false)).toEqual([]);
    });

    test("the two value sets on the barrel hold the values a config file and a listener compare against", () =>
    {
        expect(mailBarrel.MailEncryption).toEqual({ StartTls: "starttls", Tls: "tls", None: "none" });
        expect(mailBarrel.MailFailureReason).toEqual({
            Rejected: "rejected",
            Transport: "transport",
            OutcomeUnknown: "outcome-unknown",
            Error: "error",
        });
    });

    test("the types application code is written against are nameable from the barrel, and carry no runtime key", () =>
    {
        const namedTypes: readonly [
            EmbeddedContent,
            InlineMail,
            InvalidMailClassReason,
            LogMailerConfig,
            MailAddress,
            MailAddressInput,
            MailAttachmentOptions,
            MailAttachmentProblem,
            MailBytesAttachmentOptions,
            MailConfigShape,
            MailContentProblem,
            Mailer,
            MailerConfig,
            MailHeader,
            MailHeaders,
            MailHistoryConfig,
            MailHistoryStatus,
            MailHtmlBody,
            MailPreview,
            MailPreviewFile,
            MailQueueConfig,
            MailQueueOptions,
            MailRecipientLists,
            MailRecipients,
            MailSenderConfig,
            PendingMail,
            SentMail,
            SmtpMailerConfig,
            StyleDeclarations,
            StyleMap,
            UnqueueableMailReason,
        ] | null = null;

        expect(namedTypes).toBeNull();

        for (const typeName of ["PendingMail", "Mailer", "MailConfigShape", "SentMail", "MailPreview", "EmbeddedContent", "StyleDeclarations", "MailQueueOptions", "MailContentProblem", "MailAttachmentProblem", "InvalidMailClassReason", "UnqueueableMailReason", "MailHistoryStatus"])
        {
            expect([typeName, typeName in mailBarrel]).toEqual([typeName, false]);
        }
    });

    test("nothing that composes, hands over, queues or records a mail leaks onto the barrel", () =>
    {
        for (const internalName of [
            "MailFrameworkModule",
            "MailDispatcher",
            "MailComposer",
            "MailSettings",
            "MailConfigValidator",
            "MailClassGuard",
            "MailProtocol",
            "MailQueuer",
            "MailQueueOptionResolver",
            "MailOutcomeReporter",
            "MailSendGuard",
            "QueuedMailPayload",
            "MailHistory",
            "MailHistoryTable",
            "MailHistorySchemaSql",
            "MailHistoryTableInstaller",
            "MailDriverFactory",
            "SmtpMailDriver",
            "LogMailDriver",
            "DeliverQueuedMailJob",
            "DeliverQueuedMailOnceJob",
            "PruneMailHistoryJob",
            "QueuedMailExceptionHandler",
            "MessageIdFactory",
            "MailFileReader",
            "MailLinks",
            "createTransport",
            "nodemailer",
        ])
        {
            expect([internalName, internalName in mailBarrel]).toEqual([internalName, false]);
        }
    });

    test("the barrel's source names no driver and no library, so neither can be reached through it", () =>
    {
        const barrelSource = readFileSync(fileURLToPath(new URL("../../main.ts", import.meta.url)), "utf-8");

        expect(barrelSource).not.toContain("/Drivers/");
        expect(barrelSource).not.toContain("nodemailer");
        expect(barrelSource).not.toContain("/Internal/");
        expect(barrelSource).not.toContain("/FrameworkJobs/");
        expect(barrelSource).not.toContain("/History/");
    });

    test("package.json maps './mail' to the module barrel, so userland 'voltis/mail' imports resolve", () =>
    {
        const packageJsonPath = fileURLToPath(new URL("../../../../../package.json", import.meta.url));
        const packageDefinition = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
            readonly exports: Record<string, string>;
        };

        expect(packageDefinition.exports["./mail"]).toBe("./src/modules/Mail/main.ts");
    });
});
