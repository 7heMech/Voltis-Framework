import { describe, expect, test } from "bun:test";
import { join as joinPath } from "node:path";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { ProcessStreamCapture } from "@voltis/modules/Testing/Internal/Console/ProcessStreamCapture";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { LogFileReader } from "../Support/LogFileReader";
import type { LoggedEntry, LoggedValue } from "../Support/LogFileReader";

/**
 * Mail through a booted app, on the `log` mailer, which writes each mail
 * to the app's log and sends nothing: a route that sends with the `Mail`
 * facade, a route that queues on the app's `sync` queue connection, and
 * a command that sends through an injected `MailManager`. Each mail is
 * read back from the app's log file as the `log` mailer wrote it.
 *
 * The cases hold what only a booted app decides: the mail class found
 * by the class scan and built by the container with its dependency (its
 * subject comes from that dependency), the sender the app's
 * `config/mail.ts` names, which the message id's domain is also taken
 * from, links built from the routes the app's module registered and the
 * address `config/app.ts` names, the message id the route answers with
 * or the command prints, and a queued mail written to the log before
 * `queue()` returned, built in the delivery job's own scope. How the
 * `log` driver writes each field, and the scope a mail is built in for
 * each kind of caller, are tested by the Mail module's own unit and
 * integration suites.
 *
 * Each route and the command log a record on the `Witness` channel once
 * their call has returned, and each case reads the log through that
 * record, so it never judges a log the call's own records may not have
 * reached yet.
 */

const MODULE_FILES: readonly string[] = [
    "modules/Receipts/Application/Mail/ReceiptMail.ts",
    "modules/Receipts/Application/Mail/Views/ReceiptMailView.ts",
    "modules/Receipts/Application/Services/ReceiptWording.ts",
    "modules/Receipts/Interface/Commands/SendReceiptCommand.ts",
    "modules/Receipts/Interface/Routes/receipts.routes.ts",
    "modules/Receipts/ReceiptsModule.ts",
    "shared/Application/Mail/MailMessage.ts",
];

const LOG_MAILER_MESSAGE: string = "The 'log' mailer wrote a mail to the log, and sent nothing: its driver is 'log'.";

/** The sender `config/mail.ts` names, as the `log` mailer writes it. */
const CONFIGURED_SENDER: string = "Example Shop <receipts@shop.example.test>";

/**
 * A message id as the framework makes one: a UUID inside angle
 * brackets, on the domain of the sender `config/mail.ts` names.
 */
const MESSAGE_ID_ON_CONFIGURED_SENDER_DOMAIN: RegExp = /^<[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@shop\.example\.test>$/;

/**
 * `minimal-app` with the `Receipts` module, the shared mail base its
 * mail class extends, a mail config naming a sender, and the log
 * written as JSON lines to a file.
 */
function composeReceiptsApp(): Promise<string>
{
    const overrides: FixtureOverrides = {
        ...Object.fromEntries(MODULE_FILES.map((relativePath) => [
            relativePath,
            { copyFrom: FeatureFixtureComposer.overridePath("mail-sending", relativePath) },
        ])),
        "config/mail.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("mail-sending", "mail-log-with-shop-sender.ts"),
        },
        "config/logging.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("http-lifecycle", "logging-file-json.ts"),
        },
    };

    return FeatureFixtureComposer.compose("minimal-app", overrides);
}

/**
 * Every record up to and including the witness record logged once the
 * call for `orderNumber` returned.
 */
function entriesThroughWitnessOf(applicationRoot: string, witnessMessage: string, orderNumber: string): Promise<readonly LoggedEntry[]>
{
    return LogFileReader.entriesThrough(
        joinPath(applicationRoot, "storage/logs/app.log"),
        `the witness record '${witnessMessage}' of order ${orderNumber}`,
        (entry) => entry.channel === "Witness"
            && entry.message === witnessMessage
            && entry.context["orderNumber"] === orderNumber
    );
}

/**
 * The records the `log` mailer wrote for the receipt of `orderNumber`,
 * found by the subject the mail class takes from its dependency.
 */
function mailRecordsOfReceipt(entries: readonly LoggedEntry[], orderNumber: string): readonly LoggedEntry[]
{
    return entries.filter((entry) => entry.channel === "Mail"
        && entry.message === LOG_MAILER_MESSAGE
        && entry.context["subject"] === `Receipt for order ${orderNumber}`);
}

/**
 * The kind of scope each receipt of `orderNumber` was built in, as the
 * mail class logged it, in the order it was built.
 */
function scopesReceiptWasBuiltIn(entries: readonly LoggedEntry[], orderNumber: string): readonly (LoggedValue | undefined)[]
{
    return entries
        .filter((entry) => entry.channel === "Witness"
            && entry.message === "The receipt was built."
            && entry.context["orderNumber"] === orderNumber)
        .map((entry) => entry.context["scopeChannel"]);
}

/**
 * The text body the receipt of `orderNumber` is sent with: its heading
 * from the mail class's dependency, and its link from the route the
 * module registered, on the address `config/app.ts` names.
 */
function receiptTextOf(orderNumber: string): string
{
    return `Receipt for order ${orderNumber}\n\nSee your order at http://127.0.0.1/receipts/${orderNumber}`;
}

describe("mail sent and queued by an app on the log mailer, read back from its log (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("a route that sends a receipt answers with the message id of the one mail the log holds, from the sender config/mail.ts names, with both bodies linking to the app's route on app.url", async () => {
        const applicationRoot = await composeReceiptsApp();
        const featureApp = await FeatureApp.serve(applicationRoot);

        const response = await featureApp.fetch("/receipts/1001/mail?to=ada@example.test", { method: "POST" });

        expect(response.status).toBe(200);

        const sentMail = await response.json() as { readonly messageId: string };
        const entries = await entriesThroughWitnessOf(applicationRoot, "The send returned.", "1001");
        const mailRecords = mailRecordsOfReceipt(entries, "1001");

        expect(sentMail.messageId).toMatch(MESSAGE_ID_ON_CONFIGURED_SENDER_DOMAIN);
        expect(mailRecords).toHaveLength(1);
        expect(mailRecords[0]?.context["messageId"]).toBe(sentMail.messageId);
        expect(mailRecords[0]?.context["from"]).toBe(CONFIGURED_SENDER);
        expect(mailRecords[0]?.context["text"]).toBe(receiptTextOf("1001"));
        expect(mailRecords[0]?.context["html"]).toContain("<h1>Receipt for order 1001</h1>");
        expect(mailRecords[0]?.context["html"]).toContain("<a href=\"http://127.0.0.1/receipts/1001\">See your order</a>");
    });

    test("a route that queues a receipt on the sync queue connection answers 202 once the mail, built in the delivery job's own scope, is already in the log", async () => {
        const applicationRoot = await composeReceiptsApp();
        const featureApp = await FeatureApp.serve(applicationRoot);

        const response = await featureApp.fetch("/receipts/1002/mail/queued?to=grace@example.test", { method: "POST" });

        expect(response.status).toBe(202);

        // Only the records logged before the route's witness: a mail built
        // or written after queue() returned would not be among them.
        const entries = await entriesThroughWitnessOf(applicationRoot, "The queue call returned.", "1002");
        const mailRecords = mailRecordsOfReceipt(entries, "1002");

        // Built by the job that delivers a queued mail, which the Mail
        // module registered and the sync connection ran inside the call,
        // and not in the request that queued it.
        expect(scopesReceiptWasBuiltIn(entries, "1002")).toEqual(["job"]);
        expect(mailRecords).toHaveLength(1);
        expect(mailRecords[0]?.context["text"]).toBe(receiptTextOf("1002"));
    });

    test("a command that sends a receipt through an injected MailManager exits 0 and prints the message id of the one mail the log holds", async () => {
        const applicationRoot = await composeReceiptsApp();
        const featureApp = await FeatureApp.boot(applicationRoot);

        const captured = await ProcessStreamCapture.during(() => featureApp.app.callCommand("receipts:send", ["1003", "alan@example.test"]));

        expect(captured.result).toEqual({ exitCode: 0 });

        const printedMessageId = /Sent message (<[^>\s]+>)/.exec(captured.stdout)?.[1] ?? null;
        const entries = await entriesThroughWitnessOf(applicationRoot, "The send returned.", "1003");
        const mailRecords = mailRecordsOfReceipt(entries, "1003");

        expect(printedMessageId).toMatch(MESSAGE_ID_ON_CONFIGURED_SENDER_DOMAIN);
        expect(mailRecords).toHaveLength(1);
        expect(mailRecords[0]?.context["messageId"]).toBe(printedMessageId);
        expect(mailRecords[0]?.context["text"]).toBe(receiptTextOf("1003"));
    });
});
