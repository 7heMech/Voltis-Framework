import type { AuthLinksTable } from "@voltis/modules/Auth/Links/AuthLinksTable";

/** A table of mailed links as `AuthLinksTable.declare()` declares it. */
export type DeclaredAuthLinksTable = ReturnType<typeof AuthLinksTable.declare>;
