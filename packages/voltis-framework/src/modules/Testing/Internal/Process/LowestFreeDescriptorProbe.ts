import { expect } from "bun:test";
import { closeSync, writeSync } from "node:fs";

/**
 * Proves that code which opens a file descriptor and hands it to a child
 * process, such as a launcher opening its capture log for a detached
 * child's stdio, closed it again, even when the spawn failed: a leaked
 * descriptor stays open for as long as the test runner, or a server
 * process, runs.
 *
 * POSIX gives `open()` the lowest descriptor number that is free. So
 * opening the same file and closing it at once, before the code under
 * test runs, records the number the code's own open will receive;
 * opening it again afterwards receives that number again only when the
 * code closed its descriptor, since a descriptor it leaked would still
 * hold the number and push the reopen onto a higher one. The reopened
 * descriptor is written to, to show it is usable, then closed.
 *
 * A descriptor anything else opens between {@link record} and
 * {@link expectFreeAgain}, and leaves open, fails the probe too, so a case
 * runs only the code under test between the two calls.
 */
export class LowestFreeDescriptorProbe
{
    public static readonly displayName: string = "LowestFreeDescriptorProbe";

    private constructor(
        private readonly openDescriptor: () => number,
        public readonly baselineDescriptor: number
    ) {}

    /**
     * Opens a descriptor with `openDescriptor` and closes it at once,
     * recording its number: the lowest descriptor free now, which the
     * code under test's own open will receive.
     */
    public static record(openDescriptor: () => number): LowestFreeDescriptorProbe
    {
        const baselineDescriptor = openDescriptor();

        closeSync(baselineDescriptor);

        return new LowestFreeDescriptorProbe(openDescriptor, baselineDescriptor);
    }

    /**
     * Opens a descriptor again and expects it to receive the recorded
     * number, then writes `appendText` to it to show it is usable, and
     * closes it, whether or not the expectations hold.
     */
    public expectFreeAgain(appendText: string): void
    {
        const reopenedDescriptor = this.openDescriptor();

        try
        {
            // A leaked descriptor would still hold the recorded number.
            expect(reopenedDescriptor).toBe(this.baselineDescriptor);
            expect(writeSync(reopenedDescriptor, appendText)).toBeGreaterThan(0);
        }
        finally
        {
            closeSync(reopenedDescriptor);
        }
    }
}
