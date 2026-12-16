import { test } from "bun:test";

import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { InMemorySessionDriver } from "#voltis/modules/Testing/Internal/Session/InMemorySessionDriver";
import { runSessionDriverContract } from "#voltis/modules/Testing/Internal/Session/SessionDriverContract";

/**
 * The in-memory driver against the contract the database driver also
 * runs, in the live tier, so the session's integration tests, which run
 * on this driver, prove what the real store does.
 */
runSessionDriverContract({
    describeLabel: "InMemorySessionDriver, bigint user ids",
    test: test,
    userIdType: SessionUserIdType.Bigint,
    createDriver: async () => new InMemorySessionDriver(SessionUserIdType.Bigint),
});

runSessionDriverContract({
    describeLabel: "InMemorySessionDriver, uuid user ids",
    test: test,
    userIdType: SessionUserIdType.Uuid,
    createDriver: async () => new InMemorySessionDriver(SessionUserIdType.Uuid),
});
