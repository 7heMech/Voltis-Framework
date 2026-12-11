import { test } from "bun:test";

import { InMemoryMailDriver } from "#voltis/modules/Testing/Internal/Mail/InMemoryMailDriver";
import { runMailDriverContract } from "#voltis/modules/Testing/Internal/Mail/MailDriverContract";

/**
 * The in-memory driver held to the mail driver contract: the cases every
 * mail driver must pass, which the Mail module's own tests, run on this
 * driver, take for granted.
 */
runMailDriverContract({
    describeLabel: "InMemoryMailDriver",
    test: test,
    createDriver: async () =>
    {
        const driver = new InMemoryMailDriver("primary");

        return {
            driver: driver,
            messageIdsHandedOver: async () => driver.sentMails.map((mail) => mail.messageId),
        };
    },
});
