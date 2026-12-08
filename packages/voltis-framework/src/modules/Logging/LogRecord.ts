import type { Instant } from "voltis/datetime";

import type { NormalisedLogRecord } from "@voltis/modules/Logging/Formatters/LogValueNormaliser";
import type { LogLevel } from "@voltis/modules/Logging/LogLevel";

/**
 * The structured representation of a single log call, holding the values
 * the call passed: what the logger builds, and what every processor
 * receives. Before a record reaches a transport the logger writes it as a
 * {@link WrittenLogRecord}, so presentation concerns (ANSI colours, JSON
 * serialisation, file rotation) live exclusively inside the formatter and
 * transport layer.
 *
 * `extra` is intentionally mutable — processors append metadata to it before
 * the record reaches any transport. Everything else is frozen at construction
 * time.
 *
 * `timestamp` is an immutable {@link Instant}, sourced from the framework's
 * bound `Clock` at record creation. Tests can freeze the clock to assert on
 * exact log timestamps without monkey-patching globals.
 */
export type LogRecord = {
    readonly level: LogLevel;
    readonly levelName: string;
    readonly channel: string;
    readonly message: string;
    readonly context: Readonly<Record<string, unknown>>;
    readonly timestamp: Instant;
    extra: Record<string, unknown>;
};

/**
 * A log record as a transport and a formatter receive it: the record the
 * logger has written, once, for every transport.
 *
 * `context` and `extra` hold each value as a log writes it, in the plain
 * form {@link LogValueNormaliser} gives it (an `Error` as its name, message,
 * log details, stack frames and cause), with every secret the logging
 * config's masking rules name already replaced. `message` has had the
 * secrets written inside it replaced too. So whatever a transport or a
 * formatter does with these fields, built-in or an application's own, it
 * cannot write a value the masking rules hide.
 *
 * `asLogged()` hands back the record as the log call made it, holding the
 * values themselves: an `Error` is the object that was thrown, for a
 * transport that needs the live object, such as one that reports errors to
 * a tracking service. Nothing in that record is masked, so no value read
 * from it is ever written to an output. It is a function so that
 * serialising a written record, with `JSON.stringify` say, never includes
 * it.
 */
export type WrittenLogRecord = {
    readonly level: LogLevel;
    readonly levelName: string;
    readonly channel: string;
    readonly message: string;
    readonly context: NormalisedLogRecord;
    readonly extra: NormalisedLogRecord;
    readonly timestamp: Instant;
    readonly asLogged: () => LogRecord;
};
