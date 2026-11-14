// A scanned, exported class that is not a job: the container can place
// it, but it carries no job brand.
export class LedgerClient
{
    public async post(entry: string): Promise<string>
    {
        return entry;
    }
}
