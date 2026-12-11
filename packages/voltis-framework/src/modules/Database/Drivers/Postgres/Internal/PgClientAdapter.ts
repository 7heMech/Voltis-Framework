import { Client, types as pgTypeRegistry } from "pg";
import type { ClientConfig, CustomTypesConfig, QueryConfig } from "pg";
import Cursor from "pg-cursor";
import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { DecodedServerText } from "#voltis/modules/Database/Drivers/DecodedServerText";
import { PgCursorAdapter } from "#voltis/modules/Database/Drivers/Postgres/Internal/PgCursorAdapter";
import { PgTypeParsers } from "#voltis/modules/Database/Drivers/Postgres/Internal/PgTypeParsers";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { DriverCursor } from "#voltis/modules/Database/Types/DriverCursor";
import type { ConnectionOptions } from "node:tls";
import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { IsoPrecision } from "#voltis/modules/DateTime/Types/IsoPrecision";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import type { DriverConnection } from "#voltis/modules/Database/Drivers/DriverConnection";
import type { DriverQueryResult } from "#voltis/modules/Database/Types/DriverQueryResult";
import type { PgErrorTranslator } from "#voltis/modules/Database/Drivers/Postgres/Internal/PgErrorTranslator";
import type { ResolvedConnectionTarget } from "#voltis/modules/Database/Types/ResolvedConnectionTarget";

/**
 * The one member of the native cursor this adapter wraps, which the
 * library's types do not declare: its handler for a row arriving from
 * the server, where the row's cells are decoded.
 */
type RowDecodingCursor = {
    handleDataRow(dataRowMessage: unknown): void;
};

/**
 * THE ONE FILE in the framework that imports pg. The entire pg
 * dependency is contained behind this adapter — the same containment
 * the DateTime module applies to luxon: one adapter file, Voltis
 * types on every other surface, translated errors with the original
 * attached as `cause`.
 *
 * pg facts this adapter builds on, verified against pg 8.23.0:
 *
 *   - `application_name` and `statement_timeout` travel in the
 *     STARTUP packet via the client config. `client_encoding` does
 *     NOT on the pure-JS path (pg only sends it through its libpq
 *     branch), so UTF-8 is pinned through the startup `options`
 *     parameter (`-c client_encoding=UTF8`) — the encoding rule wants
 *     the negotiation explicit, never defaulted. `datestyle=ISO`
 *     rides the same parameter: the pinned temporal parsers read ISO
 *     text, so the session's output form is negotiated, never left to
 *     the server's locale.
 *   - `prepareValue` serialises UNKNOWN objects as `JSON.stringify`
 *     (after honouring a `toPostgres()` method) — which, with
 *     `toJSON()` on the datetime primitives, would bind a QUOTED
 *     string into a temporal column. `serialiseBindParameters` maps
 *     the primitives to native temporal literals before pg ever sees
 *     them.
 *   - a pinned type parser's throw is SAFE: `Query.handleDataRow`
 *     catches it, cancels the query with that exact error, and the
 *     connection survives — which is what lets the temporal parsers
 *     fail loud on unrepresentable values.
 *   - the native cursor's `handleDataRow` catches NOTHING: the same
 *     throw leaves it, and with it the socket's `data` listener the
 *     library decodes rows in. The runtime reports an exception
 *     thrown from that listener as an uncaught exception, which
 *     ends the process, so `openCursor` wraps the handler (see
 *     `endConnectionWhenRowCannotBeDecoded`).
 *   - the `types` client config is consulted per result field, which
 *     lets the pinned scalar map (`PgTypeParsers`) sit in front of
 *     pg's own registry with everything else delegating to it.
 *   - a SUBMITTABLE handed to `client.query(...)` (the native cursor
 *     included) inherits those same parsers with no per-cursor
 *     wiring: the client assigns its `TypeOverrides` to any
 *     submittable whose result carries none
 *     (`query._result._types = this._types` in pg's client), and the
 *     result selects parsers from that assignment per field — so
 *     cursor batches decode identically to `execute()` rows.
 *   - pg's `prepareValue` already converts any `ArrayBuffer` view
 *     (`Uint8Array` included) to a `Buffer`, a `bigint` to its
 *     decimal string, a `Date` to a timestamp literal, arrays to
 *     array literals, and plain objects to JSON — so parameters in
 *     the `DatabaseValue` domain need no pre-conversion here.
 *   - SASL channel binding (SCRAM-SHA-256-PLUS) IS supported by pg
 *     8.23 behind its opt-in `enableChannelBinding` client flag,
 *     preferred automatically when the server offers it over TLS. No
 *     config setting exposes it yet, so it stays off — standard SCRAM
 *     over verified TLS is the supported production path.
 *   - protocol selection is PER QUERY: `Query.requiresPreparation()`
 *     falls back to `values.length > 0`, so zero-parameter text takes
 *     the simple protocol unless `queryMode: 'extended'` pins it —
 *     which `execute()` does, for every statement. The simple protocol
 *     permits statement stacking and returns an array of results for
 *     multi-statement text; only `executeRaw` accepts that trade,
 *     deliberately.
 *   - the client emits `error` for socket failures outside a query
 *     and `end` whenever the connection closes; connect-time
 *     failures reject the connect promise instead of emitting.
 *   - a per-query `query_timeout` is honoured
 *     (`config.query_timeout || connectionParameters.query_timeout`):
 *     at expiry pg rejects the query, and destroys the stream when
 *     the query was already sent — which is what lets `ping()` and
 *     `resetSession()` bound housekeeping wedged on a half-open
 *     socket.
 *   - `end()` has two branches. With a query ACTIVE (a suspended
 *     cursor between reads counts) it destroys the socket outright,
 *     so a stream's pending read rejects `Connection terminated` and
 *     the promise settles at once. With none it is GRACEFUL: it
 *     writes Terminate, half-closes the socket, and waits for the
 *     peer's close — which a half-open link never sends until the
 *     OS abandons retransmission, minutes later. `close()` bounds
 *     that branch below.
 */
export class PgClientAdapter implements DriverConnection
{
    /** The `+` and the leading zeros of an expanded year, which has at least five digits. */
    private static readonly EXPANDED_YEAR_PREFIX: RegExp = /^\+0*(?=\d{5})/u;

    private readonly client: Client;
    private readonly deathListeners: Array<(error: DatabaseError) => void> = [];
    private announcedDeath: DatabaseError | null = null;
    private isClosingDeliberately = false;

    /**
     * The defence-in-depth read timeout for framework HOUSEKEEPING
     * round trips — the validation ping and the release-time session
     * reset. `connectTimeoutMs` reused, so proving a session alive or
     * wiping its state gets the same budget as establishing one, and
     * the backstop exists exactly when the connect backstop does.
     * `null` (no configured connect timeout) omits it, as
     * `connectionTimeoutMillis` is omitted.
     */
    private readonly housekeepingQueryTimeoutMs: number | null;

    public constructor(
        target: ResolvedConnectionTarget,
        tlsOptions: ConnectionOptions | null,
        private readonly errorTranslator: PgErrorTranslator,
        private readonly targetDescription: string,
        private readonly searchPathReapplySql: string | null = null
    )
    {
        this.client = new Client(PgClientAdapter.buildClientConfiguration(target, tlsOptions));
        this.housekeepingQueryTimeoutMs = target.connectTimeoutMs;
    }

    /**
     * Opens the physical connection. Failures reject as
     * `ConnectionFailedError`; the death listeners attach only once
     * the session is live, because connect-time failures surface here
     * rather than as a death.
     */
    public async connect(): Promise<void>
    {
        try
        {
            await this.client.connect();
        }
        catch (connectError)
        {
            throw this.errorTranslator.translateConnectFailure(connectError, this.targetDescription);
        }

        this.client.on("error", (socketError) =>
        {
            this.announceDeath(socketError);
        });

        this.client.on("end", () =>
        {
            if (this.isClosingDeliberately === false)
            {
                this.announceDeath(new Error("the server closed the connection unexpectedly"));
            }
        });
    }

    public async execute(statement: CompiledStatement): Promise<DriverQueryResult>
    {
        // `queryMode` pins the EXTENDED query protocol for every
        // statement. Without it, pg's per-query heuristic
        // (`Query.requiresPreparation()`) routes zero-parameter text
        // down the SIMPLE protocol — where the server permits
        // statement stacking (`a; b` both execute) and answers
        // multi-statement text with an ARRAY of results whose `rows`
        // this adapter would misread. Extended keeps the documented
        // contract mechanical: one statement per execute, parameters
        // bound server-side, stacked text rejected by the server
        // itself (SQLSTATE 42601). `executeRaw` below stays the one
        // deliberate simple-protocol, multi-statement surface.
        // (`@types/pg` 8.23 has not caught up with the runtime option,
        // hence the intersection type rather than a bare literal.)
        const extendedModeQuery: QueryConfig & { readonly queryMode: "extended" } = {
            text: statement.text,
            values: PgClientAdapter.serialiseBindParameters(statement.parameters),
            queryMode: "extended",
        };

        try
        {
            const result = await this.client.query(extendedModeQuery);

            return {
                rows: result.rows,
                affectedCount: result.rowCount,
                // The RowDescription's own order — the honest "first
                // column", immune to object-key enumeration reordering
                // integer-like names.
                columnNames: result.fields.map((field) => field.name),
            };
        }
        catch (queryError)
        {
            // A pinned type parser's own throw (an unrepresentable
            // temporal value) is already the domain error — pg cancels
            // the query with it verbatim and the connection survives;
            // translating it again would bury it as a cause.
            if (queryError instanceof DatabaseError)
            {
                throw queryError;
            }

            throw this.errorTranslator.translateQueryFailure(queryError, statement, this.targetDescription);
        }
    }

    public async executeRaw(sqlText: string): Promise<void>
    {
        try
        {
            await this.client.query(sqlText);
        }
        catch (queryError)
        {
            // Same pass-through as execute(): a pinned parser's own
            // domain error surfaces as itself.
            if (queryError instanceof DatabaseError)
            {
                throw queryError;
            }

            throw this.errorTranslator.translateQueryFailure(
                queryError,
                { text: sqlText, parameters: [] },
                this.targetDescription
            );
        }
    }

    /**
     * Opens a server-side cursor: the statement is parsed and bound
     * to a named portal over the extended protocol (so the server
     * rejects stacked text exactly as `execute()`'s pin does), and
     * batches are pulled through the returned `PgCursorAdapter`.
     * Rows decode through the client's pinned type parsers with no
     * cursor-side wiring — see the submittable fact in the class
     * docblock.
     *
     * An unusable connection is refused HERE, at the call — an
     * explicit guard, so the rejection is not deferred to the first
     * read — with the library's own lazy rejection (a submittable
     * queued on a closed client errors on first use) as the backstop
     * for a connection lost between this guard and the first pull.
     */
    public async openCursor(statement: CompiledStatement, batchSize: number): Promise<DriverCursor>
    {
        const connectionLoss = this.resolveConnectionLoss();

        if (connectionLoss !== null)
        {
            throw connectionLoss;
        }

        const nativeCursor = new Cursor(
            statement.text,
            PgClientAdapter.serialiseBindParameters(statement.parameters)
        );

        this.endConnectionWhenRowCannotBeDecoded(nativeCursor);
        this.client.query(nativeCursor);

        return new PgCursorAdapter({
            nativeCursor,
            statement,
            batchSize,
            errorTranslator: this.errorTranslator,
            targetDescription: this.targetDescription,
            resolveConnectionLoss: () => this.resolveConnectionLoss(),
        });
    }

    /**
     * Makes a row the cursor cannot decode end the connection with
     * the decoder's own error, in place of throwing out of the
     * socket's `data` listener (see the cursor fact in the class
     * docblock). Destroying the socket with the error takes the
     * library's own connection-error path: the pending read is
     * failed with that error, and the client's `error` event
     * announces the connection's death, so the pool evicts it. The
     * cursor cannot carry on after a row it could not decode, which
     * is why the connection is ended and not handed back.
     */
    private endConnectionWhenRowCannotBeDecoded(nativeCursor: Cursor): void
    {
        const rowDecodingCursor = nativeCursor as unknown as RowDecodingCursor;
        const decodeRow = rowDecodingCursor.handleDataRow.bind(nativeCursor);

        rowDecodingCursor.handleDataRow = (dataRowMessage: unknown): void =>
        {
            try
            {
                decodeRow(dataRowMessage);
            }
            catch (decodeFailure)
            {
                this.client.connection.stream.destroy(
                    decodeFailure instanceof Error ? decodeFailure : new Error(String(decodeFailure))
                );
            }
        };
    }

    /**
     * `DISCARD ALL` wipes every kind of session state in one round
     * trip — GUCs, temp tables, prepared statements, LISTEN
     * registrations, session advisory locks, even SET ROLE. Two
     * subtleties keep this correct: DISCARD ALL refuses to run inside
     * a transaction block, so it goes as its OWN statement (a
     * multi-statement simple query would wrap both in an implicit
     * transaction); and it resets GUCs to their session defaults,
     * which keeps startup-packet settings (application_name,
     * statement_timeout) but clobbers the post-connect `search_path`
     * SET — so the driver hands this adapter the exact establishment
     * statement to replay.
     *
     * Both statements ride the bounded housekeeping path: the pool
     * awaits this reset on the releasing caller's stack, so a socket
     * wedged at release must surface as a rejection (the pool then
     * evicts) rather than an unbounded wait that stalls the caller
     * AND the drain.
     */
    public async resetSession(): Promise<void>
    {
        await this.executeHousekeepingQuery("discard all");

        if (this.searchPathReapplySql !== null)
        {
            await this.executeHousekeepingQuery(this.searchPathReapplySql);
        }
    }

    /**
     * The one framework-housekeeping query path — `ping()` and
     * `resetSession()` ride it. Housekeeping runs on a socket of
     * UNKNOWN health (that is often why it runs at all), and its
     * caller is pool plumbing, not a query with a server-side
     * `statement_timeout` to lean on — a half-open socket never
     * reaches the server. So every housekeeping round trip carries
     * the per-query `query_timeout` (when configured): pg rejects at
     * the deadline and destroys an already-sent query's stream, so a
     * wedge always surfaces as a rejection the caller can act on.
     */
    private async executeHousekeepingQuery(sqlText: string): Promise<void>
    {
        // @types/pg 8.23.1 does not declare the per-query
        // `query_timeout` field the runtime honours
        // (`config.query_timeout || connectionParameters.query_timeout`
        // in client.js), hence the honest intersection — same shape as
        // execute()'s `queryMode` pin.
        const housekeepingQuery: QueryConfig & { readonly query_timeout?: number } =
            this.housekeepingQueryTimeoutMs === null
                ? { text: sqlText }
                : { text: sqlText, query_timeout: this.housekeepingQueryTimeoutMs };

        try
        {
            await this.client.query(housekeepingQuery);
        }
        catch (housekeepingError)
        {
            throw this.errorTranslator.translateQueryFailure(
                housekeepingError,
                { text: sqlText, parameters: [] },
                this.targetDescription
            );
        }
    }

    /**
     * Serialises outgoing parameters into what the WIRE must carry.
     * The framework's datetime primitives become native Postgres
     * temporal literals via `toIso()` (`2026-08-26`, `13:45:00.123`,
     * ISO instants) — never JSON: pg's `prepareValue` treats unknown
     * objects as `JSON.stringify` fodder, and with `toJSON()` on the
     * primitives that would bind a QUOTED string into a temporal
     * column. Arrays recurse so primitive elements inside a bound
     * Postgres array serialise identically. Everything else passes
     * through untouched — including plain objects, whose JSON path is
     * exactly right for `json` / `jsonb` binds (a primitive INSIDE
     * one serialises to its ISO form via `toJSON()`, which is the
     * honest JSON representation). Precision is explicit
     * (milliseconds) so the wire form never varies with the
     * `datetime.iso.precision` setting.
     *
     * An `Instant` past the year 9999 is written in ISO 8601's expanded
     * form (`+010000-01-01T…`), whose sign Postgres reads as a time zone
     * offset and refuses, so it is sent as Postgres writes such a year
     * itself, unsigned (`10000-01-01T…`). The local types already write
     * those years unsigned.
     */
    private static serialiseBindParameters(parameters: readonly DatabaseValue[]): unknown[]
    {
        return parameters.map((parameterValue) => PgClientAdapter.serialiseBindValue(parameterValue));
    }

    private static serialiseBindValue(parameterValue: DatabaseValue): unknown
    {
        if (parameterValue instanceof Instant)
        {
            return PgClientAdapter.unsignedExpandedYear(parameterValue.toIso({ precision: IsoPrecision.Milliseconds }));
        }

        if (parameterValue instanceof LocalDateTime || parameterValue instanceof LocalTime)
        {
            return parameterValue.toIso({ precision: IsoPrecision.Milliseconds });
        }

        if (parameterValue instanceof LocalDate)
        {
            return parameterValue.toIso();
        }

        if (Array.isArray(parameterValue))
        {
            return parameterValue.map((elementValue) => PgClientAdapter.serialiseBindValue(elementValue));
        }

        return parameterValue;
    }

    /**
     * `+010000-01-01T…` as `10000-01-01T…`: the sign and the leading zeros
     * of an expanded year past 9999 dropped. A year before 1 keeps its
     * minus sign, which Postgres refuses, as it refuses any year before 1
     * written this way.
     */
    private static unsignedExpandedYear(isoText: string): string
    {
        return isoText.replace(PgClientAdapter.EXPANDED_YEAR_PREFIX, "");
    }

    /**
     * The liveness probe. A ping targets exactly the socket state
     * (peer reset, NAT idle eviction) where the write blocks on TCP
     * retransmission for minutes, so it carries a per-query
     * `query_timeout` as defence in depth beneath the pool's
     * acquire-window race — pg rejects the query at the deadline and
     * destroys an already-sent query's stream, so the wedge always
     * surfaces as a rejection. `execute()` deliberately carries no
     * such client-side timeout: bounding real queries is the
     * server-side `statement_timeout` setting's job.
     */
    public async ping(): Promise<void>
    {
        await this.executeHousekeepingQuery("select 1");
    }

    public onDeath(notifyDeath: (error: DatabaseError) => void): void
    {
        if (this.announcedDeath !== null)
        {
            notifyDeath(this.announcedDeath);
            return;
        }

        this.deathListeners.push(notifyDeath);
    }

    public isEncrypted(): boolean
    {
        // pg keeps its socket on the private `connection.stream`; an
        // encrypted link is a TLSSocket whose `encrypted` flag is true.
        // Reading a pg-private seam is exactly what this adapter exists
        // to contain.
        const socketStream = (this.client as unknown as {
            connection?: { stream?: { encrypted?: boolean } };
        }).connection?.stream;

        return socketStream?.encrypted === true;
    }

    /**
     * Deliberate teardown, bounded like every other housekeeping
     * round trip: the pool awaits close on the reaper's sweep and on
     * the drain's idle pass, so a graceful end stalled on a half-open
     * socket has to end here rather than at the OS's TCP timeout.
     * Past the housekeeping deadline the socket is destroyed — pg's
     * own end-of-connection bookkeeping then settles its `end()`
     * promise — and the stall is reported as a rejection: the
     * connection is closed either way, and the rejection is what
     * carries "this socket was half-open" to the pool's maintenance
     * channel. Without a configured connect timeout the wait is
     * unbounded, exactly as the ping's and the reset's are.
     */
    public async close(): Promise<void>
    {
        this.isClosingDeliberately = true;

        const ending = this.client.end();

        if (this.housekeepingQueryTimeoutMs === null)
        {
            await ending;

            return;
        }

        const gracefulEnd = await PgClientAdapter.settlesWithin(ending, this.housekeepingQueryTimeoutMs);

        if (gracefulEnd === "settled")
        {
            return;
        }

        this.destroySocket();
        await ending;

        throw new ConnectionLostError(
            this.targetDescription,
            `the graceful close did not complete within ${this.housekeepingQueryTimeoutMs}ms — the peer never closed its ` +
            `side, so the socket was destroyed`
        );
    }

    /**
     * pg's own force path — what `end()` does itself when a query is
     * active — reached through the same private seam `isEncrypted()`
     * reads. Destroying the socket makes pg emit its end-of-connection
     * event, which is what a pending `end()` promise waits on.
     */
    private destroySocket(): void
    {
        const socketStream = (this.client as unknown as {
            connection?: { stream?: { destroy(): void } };
        }).connection?.stream;

        socketStream?.destroy();
    }

    private static async settlesWithin(work: Promise<unknown>, deadlineMs: number): Promise<"settled" | "expired">
    {
        let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
        const expiry = new Promise<"expired">((resolveExpiry) =>
        {
            deadlineTimer = setTimeout(() => resolveExpiry("expired"), deadlineMs);
        });

        try
        {
            return await Promise.race([work.then((): "settled" => "settled"), expiry]);
        }
        finally
        {
            clearTimeout(deadlineTimer);
        }
    }

    /**
     * The connection-usability read the cursor adapter leans on:
     * `null` while the connection can accept work, otherwise a fresh
     * `ConnectionLostError` saying why it cannot — a deliberate
     * `close()` (the pool drain's force-close path sets the flag
     * before ending the client) or an announced death, which rides as
     * `cause`. Fresh per call so every rejection carries its own
     * stack.
     */
    private resolveConnectionLoss(): ConnectionLostError | null
    {
        if (this.isClosingDeliberately)
        {
            return new ConnectionLostError(
                this.targetDescription,
                "the connection was closed and is not queryable"
            );
        }

        if (this.announcedDeath !== null)
        {
            return new ConnectionLostError(
                this.targetDescription,
                "the connection has died and is not queryable",
                { cause: this.announcedDeath }
            );
        }

        return null;
    }

    private announceDeath(rawError: unknown): void
    {
        if (this.announcedDeath !== null)
        {
            return;
        }

        this.announcedDeath = this.errorTranslator.translateDeath(rawError, this.targetDescription);

        for (const notifyDeath of this.deathListeners)
        {
            notifyDeath(this.announcedDeath);
        }

        this.deathListeners.length = 0;
    }

    private static buildClientConfiguration(
        target: ResolvedConnectionTarget,
        tlsOptions: ConnectionOptions | null
    ): ClientConfig
    {
        // @types/pg types the registry lookup against its own TypeId
        // enum overloads; the runtime accepts any OID. One contained
        // widening keeps the call sites clean.
        const fallbackGetTypeParser = pgTypeRegistry.getTypeParser as unknown as (
            oid: number,
            format?: string
        ) => (rawValue: string) => unknown;

        const clientConfiguration: ClientConfig = {
            host: target.host,
            port: target.port,
            database: target.database,
            user: target.username,
            application_name: target.applicationName,
            // The startup-packet pins — see the class docblock. UTF-8
            // per the encoding rule; datestyle=ISO because the pinned
            // temporal parsers read ISO text forms, and a server
            // defaulted to another datestyle (German, SQL) would emit
            // forms they rightly refuse. Negotiated explicitly, never
            // left to the server's locale.
            options: "-c client_encoding=UTF8 -c datestyle=ISO",
            // The shape TypeOverrides consumes is `{ getTypeParser }`;
            // the cast bridges @types/pg's enum-bound declaration.
            types: {
                getTypeParser: (oid: number, format?: string) =>
                {
                    if (format === undefined || format === "text")
                    {
                        const pinnedParser = PgTypeParsers.pinnedTextParser(oid);

                        if (pinnedParser !== null)
                        {
                            return pinnedParser;
                        }

                        const delegatedParser = fallbackGetTypeParser(oid, format);
                        let decode = delegatedParser;

                        // json[] / jsonb[] delegate their array parsing
                        // to pg, whose per-element JSON.parse knows
                        // nothing of pollution vectors — sanitise the
                        // delegated result so every JSON path into a
                        // row carries the same strip guarantee as the
                        // scalar json / jsonb parsers.
                        if (PgTypeParsers.JSON_ARRAY_OIDS.has(oid))
                        {
                            // 1009 = text[]: the same array text, its
                            // elements read as the JSON text they hold.
                            const elementTextParser = fallbackGetTypeParser(1009, format);

                            decode = (rawValue: string) =>
                                PgTypeParsers.sanitiseDelegatedJsonArray(rawValue, delegatedParser, elementTextParser);
                        }

                        // Temporal arrays delegate the same way — pg's
                        // array parser produces local-zone Dates (or
                        // strings for time[]) — and the delegated
                        // elements are then mapped onto the same
                        // datetime primitives as the pinned scalars,
                        // so no temporal read path escapes the
                        // contract.
                        if (PgTypeParsers.TEMPORAL_ARRAY_OIDS.has(oid))
                        {
                            decode = (rawValue: string) =>
                                PgTypeParsers.convertTemporalArrayValue(oid, delegatedParser(rawValue));
                        }

                        // pg's array parser drops an array's bounds, so
                        // the text of one with explicit bounds is kept
                        // beside the array it decodes to.
                        return (rawValue: string) =>
                        {
                            const decodedValue = decode(rawValue);

                            if (Array.isArray(decodedValue) && PgTypeParsers.hasExplicitArrayBounds(rawValue))
                            {
                                DecodedServerText.record(decodedValue, rawValue);
                            }

                            return decodedValue;
                        };
                    }

                    return fallbackGetTypeParser(oid, format);
                },
            } as unknown as CustomTypesConfig,
        };

        if (target.password !== null)
        {
            clientConfiguration.password = target.password;
        }

        if (target.statementTimeoutMs !== null)
        {
            clientConfiguration.statement_timeout = target.statementTimeoutMs;
        }

        // Defence in depth under the pool's own acquire race: pg's
        // default is 0 (no timeout), which leaves a stalled handshake
        // running to the OS TCP timeout in the background even after
        // the caller that wanted it has failed loud.
        if (target.connectTimeoutMs !== null)
        {
            clientConfiguration.connectionTimeoutMillis = target.connectTimeoutMs;
        }

        if (tlsOptions !== null)
        {
            clientConfiguration.ssl = tlsOptions;
        }

        return clientConfiguration;
    }
}
