import { Clock } from "@voltis/modules/DateTime/Clock";
import { ColumnCipher } from "@voltis/modules/Database/Query/Execution/ColumnCipher";
import { CursorCodec } from "@voltis/modules/Database/Query/Execution/CursorCodec";
import { DebugSqlRenderer } from "@voltis/modules/Database/Query/Execution/DebugSqlRenderer";
import { PaginationRequestReader } from "@voltis/modules/Pagination/Request/PaginationRequestReader";
import { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { QueryGrammarResolver } from "@voltis/modules/Database/Query/Grammar/QueryGrammarResolver";
import { RowAssembler } from "@voltis/modules/Database/Query/Execution/RowAssembler";
import { RowDecoder } from "@voltis/modules/Database/Query/Execution/RowDecoder";
import { StatementAnnotator } from "@voltis/modules/Database/Query/Execution/StatementAnnotator";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { MakeEncryptionManagerOverrides } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import type { PaginationSettings } from "@voltis/modules/Pagination/PaginationSettings";
import type { QueryBuilderDependencies } from "@voltis/modules/Database/Query/Builders/Types/QueryBuilderDependencies";
import type { QueryBuilderServices } from "@voltis/modules/Database/Query/Execution/Types/QueryBuilderServices";
import type { QueryTarget } from "@voltis/modules/Database/Query/Execution/QueryTarget";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

/** What a suite may vary about the services it builds; everything omitted takes the shipped default. */
export type QueryBuilderTestServiceOverrides = {
    /** The container the cipher and the cursor codec resolve the Encryption module through. */
    readonly container?: ServiceContainer;

    /** The settings the cursor codec and the request reader read — `pagination.*` as the manager reads it; `makePaginationSettings()` (`Plain` cursors) unless a suite is exercising a protected token or the sizes. */
    readonly paginationSettings?: PaginationSettings;

    /** An enabled annotator, for the suites that assert what rides a statement out. */
    readonly annotator?: StatementAnnotator;

    /** `database.streaming.idleTimeoutMs` as the builder reads it. */
    readonly streamIdleTimeoutMs?: number | null;

    /** `database.logging.slowQueryMs` as the builder reads it. */
    readonly slowQueryThresholdMs?: number | null;

    /** The time a write stamps its table's timestamps with; the framework clock, read per call, unless a suite pins one. */
    readonly statementClock?: () => Instant;
};

/**
 * The builder-side services a suite needs to construct a builder, put
 * together the way `DatabaseManager.buildConnection` puts them
 * together: one grammar over one dialect, one assembler over the
 * cipher the execution boundary uses, and the annotator DISABLED
 * unless a suite asks for it — so a golden statement carries no
 * comment nobody asked about.
 */
export function buildQueryBuilderServices(overrides: QueryBuilderTestServiceOverrides = {}): QueryBuilderServices
{
    const container = overrides.container ?? createTestServiceContainer();
    const cipher = new ColumnCipher(container);
    const paginationSettings = overrides.paginationSettings ?? makePaginationSettings();

    return {
        grammar: QueryGrammarResolver.resolve(new PostgresDialect()),
        assembler: new RowAssembler(new RowDecoder(), cipher),
        debugRenderer: new DebugSqlRenderer(),
        cursorCodec: new CursorCodec(container, paginationSettings.cursor),
        paginationRequestReader: new PaginationRequestReader(paginationSettings),
        annotator: overrides.annotator ?? StatementAnnotator.disabled(),
        columnCipher: cipher,
        settings: {
            streamIdleTimeoutMs: overrides.streamIdleTimeoutMs ?? null,
            slowQueryThresholdMs: overrides.slowQueryThresholdMs ?? null,
        },
        statementClock: overrides.statementClock ?? ((): Instant => Clock.now()),
    };
}

/**
 * A builder's whole dependency bag. A suite that only reads a
 * builder's NODE needs no target at all, so the default one refuses
 * every call — reaching the database from a shape test is a bug in the
 * test, and should say so rather than quietly succeed.
 */
export function buildQueryBuilderDependencies(
    target?: QueryTarget,
    overrides: QueryBuilderTestServiceOverrides = {}
): QueryBuilderDependencies
{
    return { target: target ?? unreachableQueryTarget(), services: buildQueryBuilderServices(overrides) };
}

/** Registers a real Encryption manager on the container, so an encrypted column's binds and a protected cursor can round-trip. */
export function withEncryption(
    container: ServiceContainer,
    overrides: MakeEncryptionManagerOverrides = {}
): ServiceContainer
{
    container.registerFrameworkSingleton(
        EncryptionManager as never,
        makeEncryptionManager(overrides) as never,
        "EncryptionManager"
    );

    return container;
}

function unreachableQueryTarget(): QueryTarget
{
    return {
        connectionName: "unreachable",
        execute: () => {
            throw new Error("this builder was built for its node alone — give it a recording target to execute against");
        },
        openStream: () => {
            throw new Error("this builder was built for its node alone — give it a recording target to stream from");
        },
    };
}
