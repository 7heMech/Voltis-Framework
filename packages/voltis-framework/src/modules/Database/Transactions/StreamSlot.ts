import type { DriverCursor } from "#voltis/modules/Database/Types/DriverCursor";
import type { OpenStream } from "#voltis/modules/Database/Query/Execution/Types/OpenStream";
import type { StatementDescription } from "#voltis/modules/Database/Query/Execution/Types/StatementDescription";

/**
 * The one stream a transaction session admits at a time: claimed at
 * the stream's first pull, holding the native cursor once it opens so
 * a control statement can close it first, and released when the
 * stream ends. `wasClosedByControl` tells the stream's lease that
 * settlement or a savepoint exit already closed the cursor, so it
 * must not close it again.
 */
export class StreamSlot
{
    public readonly statementDescription: StatementDescription;

    private openCursor: DriverCursor | null = null;
    private boundStream: OpenStream | null = null;
    private closedByControl = false;

    public constructor(statementDescription: StatementDescription)
    {
        this.statementDescription = statementDescription;
    }

    public get cursor(): DriverCursor | null
    {
        return this.openCursor;
    }

    /** The stream the slot was claimed for, so a control statement can tell it its cursor is gone. */
    public get stream(): OpenStream | null
    {
        return this.boundStream;
    }

    public get wasClosedByControl(): boolean
    {
        return this.closedByControl;
    }

    public bindCursor(cursor: DriverCursor): void
    {
        this.openCursor = cursor;
    }

    public bindStream(stream: OpenStream): void
    {
        this.boundStream = stream;
    }

    public markClosedByControl(): void
    {
        this.closedByControl = true;
    }
}
