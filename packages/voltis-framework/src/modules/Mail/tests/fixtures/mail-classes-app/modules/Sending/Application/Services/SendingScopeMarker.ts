/**
 * A dependency a suite registers as request-scoped, so a mail class that
 * takes it shows which scope the mail was built in: every instance has a
 * serial of its own, and two mails built in one scope share one instance.
 */
export class SendingScopeMarker
{
    private static instancesBuilt: number = 0;

    public readonly serial: number;

    public constructor()
    {
        SendingScopeMarker.instancesBuilt += 1;
        this.serial = SendingScopeMarker.instancesBuilt;
    }

    /** How many markers have been built since the count was last reset. */
    public static get builtCount(): number
    {
        return SendingScopeMarker.instancesBuilt;
    }

    public static resetBuiltCount(): void
    {
        SendingScopeMarker.instancesBuilt = 0;
    }
}
