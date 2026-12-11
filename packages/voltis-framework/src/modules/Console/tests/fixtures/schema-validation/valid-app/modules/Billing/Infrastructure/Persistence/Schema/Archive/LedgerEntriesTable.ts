import { foreignId, idPrimaryKey, numeric, table, text } from "#voltis/modules/Database/main";
import { invoices } from "../InvoicesTable";

// A declaration in a nested subdirectory of the schema directory:
// the scan walks the whole tree, not just its top level.
export const ledgerEntries = table("ledger_entries", {
    id: idPrimaryKey(),
    invoiceId: foreignId(() => invoices.id),
    amount: numeric(12, 2),
    memo: text().nullable(),
});
