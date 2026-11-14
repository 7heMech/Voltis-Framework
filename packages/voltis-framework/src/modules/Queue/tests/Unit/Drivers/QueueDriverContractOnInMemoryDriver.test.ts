import { test } from "bun:test";

import { InMemoryQueueDriver } from "@voltis/modules/Testing/Internal/Queue/InMemoryQueueDriver";
import { runQueueDriverContract } from "@voltis/modules/Testing/Internal/Queue/QueueDriverContract";

// This file binds the queue driver contract to the in-memory driver: its
// cases are the contract's own, declared by runQueueDriverContract(), so the
// worker and scheduler suites that run on this driver rest on what the
// database driver keeps too. The live tier binds the same cases to the
// database driver in QueueDriverContractOnDatabaseDriver.test.ts.
runQueueDriverContract({
    describeLabel: "InMemoryQueueDriver",
    test: test,
    openDriver: async function()
    {
        return new InMemoryQueueDriver();
    },
});
