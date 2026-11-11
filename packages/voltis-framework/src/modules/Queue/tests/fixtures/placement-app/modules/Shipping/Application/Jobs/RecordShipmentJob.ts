import { Job } from "@voltis/modules/Application/Job";
import { ShipmentRecordFailure } from "../Exceptions/ShipmentRecordFailure";
import { ShipmentLedger } from "../Services/ShipmentLedger";

export type RecordShipmentPayload = {
    readonly label: string;
    readonly fails: boolean;
};

// The tree's one job. Each run is recorded in the ledger under the label
// its payload carries, and a run whose payload asks it to fail then throws.
export class RecordShipmentJob extends Job<RecordShipmentPayload>
{
    public async handle(): Promise<void>
    {
        ShipmentLedger.recordRun(this.payload.label);

        if (this.payload.fails)
        {
            throw new ShipmentRecordFailure(this.payload.label);
        }
    }
}
