// A scanned class that is neither a job, a listener nor an event, so a
// key naming it must be refused before anything is built: it counts the
// instances made of it, which a suite expects to stay at zero.
export class ReportArchive
{
    public static instancesMade: number = 0;

    public constructor()
    {
        ReportArchive.instancesMade += 1;
    }
}
