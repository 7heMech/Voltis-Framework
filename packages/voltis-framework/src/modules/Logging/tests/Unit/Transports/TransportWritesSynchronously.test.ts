import { describe, expect, test } from "bun:test";

import type { TransportContract } from "@voltis/modules/Logging/Contracts/TransportContract";
import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { AbstractTransport } from "@voltis/modules/Logging/Transports/AbstractTransport";
import { ConsoleTransport } from "@voltis/modules/Logging/Transports/ConsoleTransport";
import { FileTransport } from "@voltis/modules/Logging/Transports/FileTransport";
import { NullTransport } from "@voltis/modules/Logging/Transports/NullTransport";
import { DailyRotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/DailyRotationStrategy";
import { RotatingFileTransport } from "@voltis/modules/Logging/Transports/RotatingFileTransport";

/**
 * What each built-in transport says about its synchronous write. The
 * logger counts a record sent through its synchronous path as written only
 * by a transport that says it wrote the record before `handleSync()`
 * returned, and the framework writes a fatal failure's record to stderr
 * as well when none did. So a transport that claimed `true` for a write it
 * had only started would let that record be lost, and one that claimed
 * `false` for a write it had finished would put a needless line on stderr.
 *
 * `AbstractTransport` gives no default, so a subclass that buffers or sends
 * later can never inherit `true` by leaving the property out.
 */

/** A path no case writes to: building a file transport opens nothing. */
const UNUSED_LOG_PATH = "/tmp/voltis-transport-writes-synchronously-unused.log";

/** A subclass that leaves the property out, which the compiler refuses. */
// @ts-expect-error A subclass of AbstractTransport must state writesSynchronously, which has no default.
class SubclassThatOmitsTheProperty extends AbstractTransport
{
    protected async writeFormattedRecord(): Promise<void>
    {
        return;
    }

    protected writeFormattedRecordSync(): void
    {
        return;
    }
}

describe("each transport's writesSynchronously", () =>
{
    test.each([
        ["ConsoleTransport", (): TransportContract => new ConsoleTransport({ formatter: new JsonFormatter() })],
        ["FileTransport", (): TransportContract => new FileTransport({ absolutePath: UNUSED_LOG_PATH, formatter: new JsonFormatter() })],
        [
            "RotatingFileTransport",
            (): TransportContract => new RotatingFileTransport({
                absolutePath: UNUSED_LOG_PATH,
                formatter: new JsonFormatter(),
                rotationStrategy: new DailyRotationStrategy(),
            }),
        ],
    ])("%s says true: its synchronous write has finished when handleSync() returns", (_transportName, buildTransport: () => TransportContract) =>
    {
        expect(buildTransport().writesSynchronously).toBe(true);
    });

    test("NullTransport says false: it is handed every record and writes none", () =>
    {
        expect(new NullTransport().writesSynchronously).toBe(false);
    });

    test("a subclass of AbstractTransport that leaves the property out is refused by the compiler, and holds no value at run time", () =>
    {
        const omitted = new SubclassThatOmitsTheProperty({ formatter: new JsonFormatter() }) as unknown as { writesSynchronously: unknown };

        // The class above is what this case pins; at run time it shows the
        // property is never filled in for it.
        expect(omitted.writesSynchronously).toBeUndefined();
    });
});
