import type { SessionTable } from "@voltis/modules/Session/Drivers/Database/SessionTable";

/** The session table as `SessionTable.declare()` declares it. */
export type DeclaredSessionTable = ReturnType<typeof SessionTable.declare>;
