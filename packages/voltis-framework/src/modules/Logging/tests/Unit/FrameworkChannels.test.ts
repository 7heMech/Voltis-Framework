import { describe, expect, test } from "bun:test";

import { FRAMEWORK_CHANNELS, isFrameworkChannel } from "#voltis/modules/Logging/FrameworkChannels";

describe("FrameworkChannels", () => {
    describe("FRAMEWORK_CHANNELS", () => {
        test("contains every reserved framework channel name", () => {
            // These names are owned by the framework. `LoggerConfigurator`
            // rejects collisions in `config('logging.channels')` against this
            // exact set, so any addition here must be intentional and tracked.
            // `FrameworkChannelCoverage.test.ts` enforces the other direction:
            // every channel framework code actually emits on appears here.
            expect(FRAMEWORK_CHANNELS.has("Application")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Kernel")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Console")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("HTTP")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Router")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Container")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Server")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Encryption")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Hashing")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Database")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Queue")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Events")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Session")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("View")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Mail")).toBe(true);
            expect(FRAMEWORK_CHANNELS.has("Auth")).toBe(true);
            expect(FRAMEWORK_CHANNELS.size).toBe(16);
        });
    });

    describe("isFrameworkChannel", () => {
        test("returns true for every reserved framework channel", () => {
            expect(isFrameworkChannel("Application")).toBe(true);
            expect(isFrameworkChannel("Kernel")).toBe(true);
            expect(isFrameworkChannel("Console")).toBe(true);
            expect(isFrameworkChannel("HTTP")).toBe(true);
        });

        test("returns false for userland channel names", () => {
            expect(isFrameworkChannel("app")).toBe(false);
            expect(isFrameworkChannel("Billing")).toBe(false);
            expect(isFrameworkChannel("Payments")).toBe(false);
        });

        test("is case-sensitive — 'http' and 'HTTP' are not the same channel", () => {
            // Reserved channels are referenced from framework code by exact name.
            // A case-insensitive match would let userland declare `http` and
            // mute framework HTTP records by accident.
            expect(isFrameworkChannel("http")).toBe(false);
            expect(isFrameworkChannel("application")).toBe(false);
            expect(isFrameworkChannel("kernel")).toBe(false);
        });

        test("returns false for the empty string", () => {
            expect(isFrameworkChannel("")).toBe(false);
        });
    });
});
