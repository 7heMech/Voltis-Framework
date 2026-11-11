// A deliberate default export, not the Voltis style: the scan still gives
// such a class an export path, so the container must place it, and this
// is the fixture's one class of that export shape.
// eslint-disable-next-line no-restricted-syntax -- the default export is the shape under test
export default class PurgeReportsJob
{
    public describe(): string
    {
        return "purge-reports";
    }
}
