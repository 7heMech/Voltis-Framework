import { describe, expect, test } from "bun:test";

import { CursorProtection } from "#voltis/modules/Pagination/Enums/CursorProtection";
import { PaginationConfigInvalidError } from "#voltis/modules/Pagination/Errors/PaginationConfigInvalidError";
import { PaginationConfigValidator } from "#voltis/modules/Pagination/Internal/PaginationConfigValidator";
import type { PaginationConfigShape } from "#voltis/modules/Pagination/Config/PaginationConfig";

/**
 * The boot-time judgement of `config/pagination.ts`. Every refusal is
 * pinned to its key path and its message, so a case can never pass by
 * tripping a neighbouring check: a bad `maxSize` must be refused AS
 * `pagination.maxSize`, not as an accidental `defaultSize > maxSize`.
 */

/** The shipped defaults — every case varies exactly one thing from here. */
function configWith(patch: Partial<PaginationConfigShape> = {}): PaginationConfigShape
{
    return { cursor: CursorProtection.Encrypted, defaultSize: 20, maxSize: 100, maxLinkWindow: 100, ...patch };
}

function captureInvalidError(paginationConfig: PaginationConfigShape): PaginationConfigInvalidError
{
    try
    {
        PaginationConfigValidator.validate(paginationConfig);
    }
    catch (thrown)
    {
        if (thrown instanceof PaginationConfigInvalidError)
        {
            return thrown;
        }

        throw new Error(`expected a PaginationConfigInvalidError, received ${String(thrown)}`);
    }

    throw new Error("expected the config to be refused, but it was accepted");
}

/** Values outside a positive-safe-integer domain, each with the way it fails. */
const NOT_A_POSITIVE_SAFE_INTEGER: readonly [label: string, value: unknown][] = [
    ["zero", 0],
    ["a negative number", -1],
    ["negative zero", -0],
    ["a fraction", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["an integer past the safe range", 2 ** 53],
    ["a numeric string", "20"],
    ["null", null],
    ["a boolean", true],
];

describe("PaginationConfigValidator", () => {
    describe("pagination.cursor", () => {
        test("each of the three protections passes", () => {
            for (const protection of Object.values(CursorProtection))
            {
                expect(() => PaginationConfigValidator.validate(configWith({ cursor: protection }))).not.toThrow();
            }
        });

        test("an unknown protection is refused, naming the three spellings that exist", () => {
            const failure = captureInvalidError(configWith({ cursor: "plaintext" as never }));

            expect(failure.configKeyPath).toBe("pagination.cursor");
            expect(failure.message).toContain("received 'plaintext'");
            expect(failure.message).toContain("use \"encrypted\", \"signed\" or \"plain\".");
        });

        test("a non-string in place of the protection is refused on the same key path", () => {
            const failure = captureInvalidError(configWith({ cursor: null as never }));

            expect(failure.configKeyPath).toBe("pagination.cursor");
            expect(failure.message).toContain("received null");
        });
    });

    describe("pagination.defaultSize", () => {
        test.each(NOT_A_POSITIVE_SAFE_INTEGER)("%s is refused on pagination.defaultSize, naming the received value", (_, value) => {
            const failure = captureInvalidError(configWith({ defaultSize: value as never }));

            expect(failure.configKeyPath).toBe("pagination.defaultSize");
            expect(failure.message).toContain("received");
            expect(failure.message).toContain("use a positive whole number.");
        });

        test("1 is a legal default size", () => {
            expect(() => PaginationConfigValidator.validate(configWith({ defaultSize: 1 }))).not.toThrow();
        });
    });

    describe("pagination.maxSize", () => {
        test.each(NOT_A_POSITIVE_SAFE_INTEGER)("%s is refused on pagination.maxSize, naming the received value", (_, value) => {
            // defaultSize is lowered to 1 so the ceiling check itself is
            // what fires, never the defaultSize-above-maxSize comparison.
            const failure = captureInvalidError(configWith({ defaultSize: 1, maxSize: value as never }));

            expect(failure.configKeyPath).toBe("pagination.maxSize");
            expect(failure.message).toContain("received");
            expect(failure.message).toContain("use a positive whole number.");
        });

        test("1 is a legal ceiling when the default size is 1", () => {
            expect(() => PaginationConfigValidator.validate(configWith({ defaultSize: 1, maxSize: 1 }))).not.toThrow();
        });
    });

    describe("pagination.maxLinkWindow", () => {
        test.each(NOT_A_POSITIVE_SAFE_INTEGER)("%s is refused on pagination.maxLinkWindow, naming the received value", (_, value) => {
            const failure = captureInvalidError(configWith({ maxLinkWindow: value as never }));

            expect(failure.configKeyPath).toBe("pagination.maxLinkWindow");
            expect(failure.message).toContain("received");
            expect(failure.message).toContain("use a positive whole number.");
        });

        test("1 is a legal link window — a page control of one page", () => {
            expect(() => PaginationConfigValidator.validate(configWith({ maxLinkWindow: 1 }))).not.toThrow();
        });

        test("the link window is independent of the sizes — below defaultSize or above maxSize is legal either way", () => {
            expect(() => PaginationConfigValidator.validate(configWith({ maxLinkWindow: 5 }))).not.toThrow();
            expect(() => PaginationConfigValidator.validate(configWith({ maxLinkWindow: 10_000 }))).not.toThrow();
        });

        test("the sizes are judged first — a bad maxLinkWindow beside a default above the ceiling is reported on pagination.defaultSize", () => {
            const failure = captureInvalidError(configWith({ defaultSize: 50, maxSize: 20, maxLinkWindow: 0 }));

            expect(failure.configKeyPath).toBe("pagination.defaultSize");
        });
    });

    describe("defaultSize against maxSize", () => {
        test("a default size above the ceiling is refused on pagination.defaultSize, naming both numbers", () => {
            const failure = captureInvalidError(configWith({ defaultSize: 50, maxSize: 20 }));

            expect(failure.configKeyPath).toBe("pagination.defaultSize");
            expect(failure.message).toContain("received 50");
            expect(failure.message).toContain("exceeds pagination.maxSize (20)");
        });

        test("a default size equal to the ceiling is legal", () => {
            expect(() => PaginationConfigValidator.validate(configWith({ defaultSize: 100, maxSize: 100 }))).not.toThrow();
        });

        test("the shipped defaults pass unchanged", () => {
            expect(() => PaginationConfigValidator.validate(configWith())).not.toThrow();
        });
    });

    describe("the block itself", () => {
        test.each([
            ["null", null],
            ["an array", []],
            ["a string", "encrypted"],
        ] as const)("%s in place of the block is refused naming pagination", (_, blockValue) => {
            const failure = captureInvalidError(blockValue as never);

            expect(failure.configKeyPath).toBe("pagination");
            expect(failure.message).toContain("it must be a plain object.");
        });
    });
});
