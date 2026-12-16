import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LowestFreeDescriptorProbe } from "#voltis/modules/Testing/Internal/Process/LowestFreeDescriptorProbe";

/**
 * The probe that proves a launcher closed the descriptor it opened for a
 * child's stdio. It must pass for code that closes its descriptor, fail
 * for code that leaks one, and never leak a descriptor of its own, or
 * every later probe in the same process would read a leak that is not
 * there. Each case opens a file in a temporary directory, standing in
 * for a capture log, and plays the code under test itself.
 */

let temporaryDirectory: string;
let probedFilePath: string;

/** Opens the probed file for appending, as a capture log is opened for a child. */
function openProbedFile(): number
{
    return openSync(probedFilePath, "a", 0o644);
}

/** The lowest descriptor number free now, read by opening one and closing it at once. */
function lowestFreeDescriptorNow(): number
{
    const descriptor = openProbedFile();

    closeSync(descriptor);

    return descriptor;
}

/**
 * The descriptor number a failed `expectFreeAgain()` received, read from
 * its failure: the probe reports it as the received value. A process may
 * hold descriptors above the lowest free one (a test runner's worker
 * does), so the number is read rather than assumed to be the next one up.
 */
function receivedDescriptorOf(failure: Error): number
{
    const received = /Received: (\d+)/.exec(failure.message);

    if (received === null || received[1] === undefined)
    {
        throw new Error(`The probe's failure names no received descriptor: ${failure.message}`);
    }

    return Number(received[1]);
}

beforeEach(() =>
{
    temporaryDirectory = mkdtempSync(joinPath(tmpdir(), "voltis-descriptor-probe-"));
    probedFilePath = joinPath(temporaryDirectory, "capture.log");
});

afterEach(() =>
{
    rmSync(temporaryDirectory, { recursive: true, force: true });
});

describe("LowestFreeDescriptorProbe", () =>
{
    test("record() leaves the descriptor it opened closed, and records the lowest number free", () =>
    {
        const probe = LowestFreeDescriptorProbe.record(openProbedFile);

        expect(lowestFreeDescriptorNow()).toBe(probe.baselineDescriptor);
    });

    test("expectFreeAgain() passes for code that opened the same file and closed its descriptor, and writes its text to the file", () =>
    {
        const probe = LowestFreeDescriptorProbe.record(openProbedFile);
        const codeUnderTestDescriptor = openProbedFile();

        closeSync(codeUnderTestDescriptor);
        probe.expectFreeAgain("an append after the launch \u{1F642}\n");

        expect(codeUnderTestDescriptor).toBe(probe.baselineDescriptor);
        expect(readFileSync(probedFilePath, "utf-8")).toBe("an append after the launch \u{1F642}\n");
    });

    test("expectFreeAgain() fails for code that leaked its descriptor, since the reopen receives a higher number", () =>
    {
        const probe = LowestFreeDescriptorProbe.record(openProbedFile);
        const leakedDescriptor = openProbedFile();

        try
        {
            const failure = FailureCapture.thrown(() => probe.expectFreeAgain("an append after the launch\n"), Error);

            expect(failure.message).toContain(`Expected: ${probe.baselineDescriptor}`);
            expect(receivedDescriptorOf(failure)).toBeGreaterThan(probe.baselineDescriptor);
        }
        finally
        {
            closeSync(leakedDescriptor);
        }
    });

    test("expectFreeAgain() closes the descriptor it reopened even when it fails, so it leaks nothing a later probe would read", () =>
    {
        const probe = LowestFreeDescriptorProbe.record(openProbedFile);
        const leakedDescriptor = openProbedFile();

        const failure = FailureCapture.thrown(() => probe.expectFreeAgain("an append after the launch\n"), Error);
        const failedReopen = receivedDescriptorOf(failure);

        closeSync(leakedDescriptor);

        // With both descriptors closed, the recorded number and the one the
        // failed reopen received are the two lowest free again: a reopen
        // the probe left open would push the second onto a higher number.
        const firstReopen = openProbedFile();
        const secondReopen = openProbedFile();

        try
        {
            expect(firstReopen).toBe(probe.baselineDescriptor);
            expect(secondReopen).toBe(failedReopen);
        }
        finally
        {
            closeSync(firstReopen);
            closeSync(secondReopen);
        }
    });

    test("expectFreeAgain() fails when the reopened descriptor takes no bytes, rather than passing on the number alone", () =>
    {
        const probe = LowestFreeDescriptorProbe.record(openProbedFile);
        const failure = FailureCapture.thrown(() => probe.expectFreeAgain(""), Error);

        expect(failure.message).toContain("toBeGreaterThan");
    });
});
