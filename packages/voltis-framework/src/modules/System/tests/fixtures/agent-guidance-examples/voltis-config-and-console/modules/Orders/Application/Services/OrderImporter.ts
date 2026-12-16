export class OrderImporter
{
    public async importFile(_path: string, _currency: string, _dryRun: boolean): Promise<{ readonly imported: number; readonly rejected: number }>
    {
        return { imported: 0, rejected: 0 };
    }
}
