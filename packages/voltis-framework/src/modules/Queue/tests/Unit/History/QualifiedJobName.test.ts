import { describe, expect, test } from "bun:test";

import { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";
import { QualifiedJobName } from "#voltis/modules/Queue/History/QualifiedJobName";

/**
 * `QualifiedJobName` is how an operator names a job class to
 * `queue:retry --job`: the module that declares the class, a colon, and
 * the class's name. A queued row names its class by a longer key, the
 * class's file and then its name, so the name is read off the key, and
 * the module is what tells apart two classes of one name.
 *
 * `--job` matches a name against the names read off the failed jobs'
 * keys by equality, so what is pinned here is exactly which key gives
 * which name, which keys give none, and which text is a name at all.
 */

/** A key as the scanner writes one for a class in a module: its file, `#`, its name. */
const RECEIPT_JOB_KEY: string = "modules/Orders/Application/Jobs/SendOrderReceiptJob.ts#SendOrderReceiptJob";

describe("QualifiedJobName.ofClassKey() names a class by its module and its class name", () =>
{
    test("a class under modules/<Module>/ is <Module>:<ClassName>, however deep its file sits", () =>
    {
        // modules/Orders/Application/Jobs/SendOrderReceiptJob.ts#SendOrderReceiptJob
        expect(QualifiedJobName.ofClassKey(RECEIPT_JOB_KEY)).toBe("Orders:SendOrderReceiptJob");
        expect(QualifiedJobName.ofClassKey("modules/Orders/SendOrderReceiptJob.ts#SendOrderReceiptJob")).toBe("Orders:SendOrderReceiptJob");
        expect(QualifiedJobName.ofClassKey("modules/Orders/Application/Jobs/Receipts/Email/Send.ts#SendOrderReceiptJob")).toBe(
            "Orders:SendOrderReceiptJob"
        );
    });

    test("the name is the class's, after the last #, never the file's", () =>
    {
        expect(QualifiedJobName.ofClassKey("modules/Orders/Application/Jobs/receipts.ts#SendOrderReceiptJob")).toBe(
            "Orders:SendOrderReceiptJob"
        );
        expect(QualifiedJobName.ofClassKey("modules/Orders/odd#directory/Send.ts#SendOrderReceiptJob")).toBe(
            "Orders:SendOrderReceiptJob"
        );
    });

    test("two modules' classes of one name get different names, which is what the module is in the name for", () =>
    {
        const ordersName = QualifiedJobName.ofClassKey("modules/Orders/Application/Jobs/SendEmailJob.ts#SendEmailJob");
        const billingName = QualifiedJobName.ofClassKey("modules/Billing/Application/Jobs/SendEmailJob.ts#SendEmailJob");

        expect([ordersName, billingName]).toEqual(["Orders:SendEmailJob", "Billing:SendEmailJob"]);
    });

    test("two classes of one name in one module, in different files, share a name", () =>
    {
        expect(QualifiedJobName.ofClassKey("modules/Orders/Application/Jobs/SendEmailJob.ts#SendEmailJob")).toBe(
            QualifiedJobName.ofClassKey("modules/Orders/Application/Jobs/Legacy/SendEmailJob.ts#SendEmailJob")
        );
    });

    test("a queued listener's class is named the same way, by its module and its name", () =>
    {
        expect(QualifiedJobName.ofClassKey("modules/Accounts/Application/Listeners/SendWelcomeEmail.ts#SendWelcomeEmail")).toBe(
            "Accounts:SendWelcomeEmail"
        );
    });

    test("a class under shared/ is Shared:<ClassName>", () =>
    {
        expect(QualifiedJobName.SHARED_MODULE).toBe("Shared");
        expect(QualifiedJobName.ofClassKey("shared/Application/Jobs/SendStatusReportJob.ts#SendStatusReportJob")).toBe(
            "Shared:SendStatusReportJob"
        );
        expect(QualifiedJobName.ofClassKey("shared/SendStatusReportJob.ts#SendStatusReportJob")).toBe("Shared:SendStatusReportJob");
    });

    test("one of the framework's own jobs is voltis:<ClassName>, read off the prefix its registry gives every key", () =>
    {
        expect(QualifiedJobName.FRAMEWORK_MODULE).toBe("voltis");
        expect(FrameworkJobRegistry.KEY_PREFIX).toBe("voltis#");
        expect(QualifiedJobName.ofClassKey(`${FrameworkJobRegistry.KEY_PREFIX}PruneFinishedJobsJob`)).toBe("voltis:PruneFinishedJobsJob");
    });

    test("a class name outside ASCII, or with $ or _ in it, is kept as it is", () =>
    {
        expect(QualifiedJobName.ofClassKey("modules/Café/Application/Jobs/RésuméJob.ts#RésuméJob")).toBe(
            "Café:RésuméJob"
        );
        expect(QualifiedJobName.ofClassKey("modules/Orders/Application/Jobs/Odd.ts#$Send_Receipt_Job")).toBe("Orders:$Send_Receipt_Job");
    });

    test.each([
        ["a class declared outside modules/ and shared/", "bootstrap/Jobs/WarmCacheJob.ts#WarmCacheJob"],
        ["a class in a file at the application's root", "WarmCacheJob.ts#WarmCacheJob"],
        ["a file directly under modules/, in no module's directory", "modules/WarmCacheJob.ts#WarmCacheJob"],
        ["a key that is shared with no file after it", "shared#WarmCacheJob"],
        ["a key that is modules with no file after it", "modules#WarmCacheJob"],
        ["a directory that only starts with modules", "modulesOld/Orders/WarmCacheJob.ts#WarmCacheJob"],
        ["a key with no # in it", "modules/Orders/Application/Jobs/WarmCacheJob.ts"],
        ["a key with nothing after its #", "modules/Orders/Application/Jobs/WarmCacheJob.ts#"],
        ["a framework key with nothing after its #", "voltis#"],
        ["a key that is only a class name", "WarmCacheJob"],
        ["an empty key", ""],
        ["a key that is only #", "#"],
    ])("%s has no qualified name, so its jobs are named only by id", (_label, jobClassKey) =>
    {
        expect(QualifiedJobName.ofClassKey(jobClassKey)).toBeNull();
    });

    test.each([
        ["a module directory with a colon in it", "modules/Or:ders/Jobs/SendJob.ts#SendJob"],
        ["a class name with a colon in it", "modules/Orders/Jobs/SendJob.ts#Send:Job"],
        ["a class name with a space in it", "modules/Orders/Jobs/SendJob.ts#Send Job"],
        ["a class name with a line break in it", "modules/Orders/Jobs/SendJob.ts#Send\nJob"],
        ["a class name with an escape character in it", "modules/Orders/Jobs/SendJob.ts#Send\x1bJob"],
        ["a module directory with a NUL in it", "modules/Or\x00ders/Jobs/SendJob.ts#SendJob"],
        ["an empty module directory", "modules//Jobs/SendJob.ts#SendJob"],
    ])("%s gives no name rather than one that could not be typed back", (_label, jobClassKey) =>
    {
        // Only someone editing a row could write such a key. A name read
        // off it would not be one isWellFormed() admits, so --job could
        // never be given it.
        expect(QualifiedJobName.ofClassKey(jobClassKey)).toBeNull();
    });

    test("every name it gives is one isWellFormed() admits, so a listed name can always be passed to --job", () =>
    {
        const keys = [
            RECEIPT_JOB_KEY,
            "shared/Application/Jobs/SendStatusReportJob.ts#SendStatusReportJob",
            "voltis#PruneFinishedJobsJob",
            "modules/Café/Application/Jobs/RésuméJob.ts#RésuméJob",
            "modules/Orders/Application/Jobs/Odd.ts#$Send_Receipt_Job",
            "modules/my-module.v2/Jobs/SendJob.ts#SendJob",
        ];

        for (const jobClassKey of keys)
        {
            const name = QualifiedJobName.ofClassKey(jobClassKey);

            expect(name).not.toBeNull();
            expect(QualifiedJobName.isWellFormed(name as string)).toBe(true);
        }
    });
});

describe("QualifiedJobName.isWellFormed() admits one module and one class name around one colon", () =>
{
    test.each([
        "Orders:SendOrderReceiptJob",
        "Shared:SendStatusReportJob",
        "voltis:PruneFinishedJobsJob",
        "Café:RésuméJob",
        "my-module.v2:$Send_Receipt_Job",
        "a:b",
    ])("'%s' is a name", (text) =>
    {
        expect(QualifiedJobName.isWellFormed(text)).toBe(true);
    });

    test.each([
        ["a class name alone", "SendOrderReceiptJob"],
        ["a module with no class name", "Orders:"],
        ["a class name with no module", ":SendOrderReceiptJob"],
        ["a colon alone", ":"],
        ["an empty string", ""],
        ["two colons", "Orders:Send:Job"],
        ["a doubled colon", "Orders::SendJob"],
        ["a path in the module part", "modules/Orders:SendJob"],
        ["a class key", "modules/Orders/Application/Jobs/SendJob.ts#SendJob"],
        ["a # in the class part", "Orders:Send#Job"],
        ["a backslash in the module part", "Or\\ders:SendJob"],
        ["a space inside", "Orders:Send Job"],
        ["a space before it", " Orders:SendJob"],
        ["a space after it", "Orders:SendJob "],
        ["a tab inside", "Orders:\tSendJob"],
        ["a line break after it", "Orders:SendJob\n"],
        ["an escape character inside", "Orders:Send\x1bJob"],
        ["a NUL inside", "Orders:Send\x00Job"],
        ["a C1 control character inside", "Orders:Send\u009bJob"],
        ["a no-break space inside", "Orders:Send\u00A0Job"],
    ])("%s is not a name", (_label, text) =>
    {
        expect(QualifiedJobName.isWellFormed(text)).toBe(false);
    });

    test("a very long name is judged without backtracking", () =>
    {
        const longPart = "a".repeat(200_000);

        expect(QualifiedJobName.isWellFormed(`${longPart}:${longPart}`)).toBe(true);
        expect(QualifiedJobName.isWellFormed(`${longPart}:${longPart}:`)).toBe(false);
    });
});

describe("QualifiedJobName.isClassNameAlone() tells a class name given with no module from a name of any other wrong form", () =>
{
    test.each(["SendOrderReceiptJob", "$Send_Receipt_Job", "RésuméJob", "a"])("'%s' is a class name alone", (text) =>
    {
        expect(QualifiedJobName.isClassNameAlone(text)).toBe(true);
        expect(QualifiedJobName.isWellFormed(text)).toBe(false);
    });

    test.each([
        ["a whole name", "Orders:SendOrderReceiptJob"],
        ["a module with no class name", "Orders:"],
        ["a class key", "modules/Orders/Application/Jobs/SendJob.ts#SendJob"],
        ["a path", "Orders/SendJob"],
        ["two words", "Send Job"],
        ["a name with an escape character in it", "Send\x1bJob"],
        ["an empty string", ""],
    ])("%s is not", (_label, text) =>
    {
        expect(QualifiedJobName.isClassNameAlone(text)).toBe(false);
    });
});
