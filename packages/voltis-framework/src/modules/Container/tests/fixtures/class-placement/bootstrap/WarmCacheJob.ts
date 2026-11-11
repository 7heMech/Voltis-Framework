// Exported, but outside modules/ and shared/, the two directories the
// container scans, so the container knows no such class.
export class WarmCacheJob
{
    public describe(): string
    {
        return "warm-cache";
    }
}
