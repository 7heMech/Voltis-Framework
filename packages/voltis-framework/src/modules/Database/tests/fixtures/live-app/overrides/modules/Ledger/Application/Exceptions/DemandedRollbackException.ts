// Composed over `live-app` as `modules/Ledger/Application/Exceptions/DemandedRollbackException.ts`.
import { AppException } from "@voltis/modules/ExceptionHandling/main";

// Thrown inside a transaction to roll it back on purpose.
export class DemandedRollbackException extends AppException
{
    public constructor()
    {
        super("The ledger work asked for its transaction to roll back.");
        this.name = "DemandedRollbackException";
    }
}
