import type { QueueTables } from "#voltis/modules/Queue/Drivers/Database/QueueTables";

export type DeclaredQueueTables = ReturnType<typeof QueueTables.declare>;
