/**
 * Per-invocation database state, resolved through the active request
 * scope's instance store — one instance per HTTP request, console
 * command invocation, or out-of-band frame, never shared across
 * concurrent work.
 *
 * Today it carries the sticky read-your-writes flags: once an
 * invocation performs a write-routed query on a connection, that
 * connection's name is flagged here and the invocation's later
 * read-routed queries stay on the write side, so replication lag can
 * never lose the caller's own writes. The flags ride a request-scoped
 * SERVICE rather than a channel context deliberately — the instance
 * store exists in every frame kind, so sticky behaves identically for
 * HTTP, console, and out-of-band work.
 *
 * This is also the natural home for future per-invocation database
 * state (a request-pinned transaction session, for example).
 */
export class DatabaseRequestState
{
    private readonly stickyWriteConnectionNames = new Set<string>();

    public flagStickyWrite(connectionName: string): void
    {
        this.stickyWriteConnectionNames.add(connectionName);
    }

    public hasStickyWrite(connectionName: string): boolean
    {
        return this.stickyWriteConnectionNames.has(connectionName);
    }
}
