import { AppException } from "#voltis/modules/ExceptionHandling/AppException";

// What the tree's job throws when its payload asks it to fail, naming the
// run by its label.
export class ShipmentRecordFailure extends AppException
{
    public static override readonly displayName: string = "ShipmentRecordFailure";

    public constructor(label: string, options?: { cause?: unknown })
    {
        super(`The shipment '${label}' could not be recorded.`, options);
        this.name = "ShipmentRecordFailure";
    }
}
