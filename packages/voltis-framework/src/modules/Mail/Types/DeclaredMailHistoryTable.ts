import type { MailHistoryTable } from "@voltis/modules/Mail/History/MailHistoryTable";

/** The mail history table as `MailHistoryTable.declare()` declares it. */
export type DeclaredMailHistoryTable = ReturnType<typeof MailHistoryTable.declare>;
