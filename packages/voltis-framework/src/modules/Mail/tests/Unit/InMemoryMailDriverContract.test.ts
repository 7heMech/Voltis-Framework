import { test } from "bun:test";

import { InMemoryMailDriver } from "@voltis/modules/Testing/Internal/Mail/InMemoryMailDriver";
import { runMailDriverContract } from "@voltis/modules/Testing/Internal/Mail/MailDriverContract";

/**
 * The in-memory driver against the contract the SMTP driver also runs,
 * in the live tier, so the Mail module's tests, which run on this driver,
 * prove what a real mail server sees.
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
