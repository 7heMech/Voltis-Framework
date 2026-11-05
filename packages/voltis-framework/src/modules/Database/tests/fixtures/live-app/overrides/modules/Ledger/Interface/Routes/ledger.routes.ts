// Composed over `live-app` as `modules/Ledger/Interface/Routes/ledger.routes.ts`.
import type { Router } from "@voltis/modules/Http/main";

import { LedgerController } from "../Controllers/LedgerController";

// The routes the events' assembled cases drive.
export function registerLedgerRoutes(router: Router): void
{
    router.post("/ledger/accounts", LedgerController.open);
    router.post("/ledger/accounts/pair", LedgerController.openPair);
    router.post("/ledger/accounts/with-statement", LedgerController.openWithStatement);
    router.post("/ledger/accounts/in-transaction", LedgerController.openInTransaction);
    router.post("/ledger/accounts/with-transaction-statement", LedgerController.openWithTransactionStatement);
    router.post("/ledger/accounts/after-rollback", LedgerController.openAfterRollback);
    router.post("/ledger/accounts/retried", LedgerController.openRetried);
    router.post("/ledger/accounts/beside-failed-savepoint", LedgerController.openBesideFailedSavepoint);
    router.post("/ledger/accounts/losing-connection", LedgerController.openThenLoseConnection);
    router.put("/ledger/accounts/:id", LedgerController.rename);
    router.get("/ledger/deliveries", LedgerController.deliveries);
}
