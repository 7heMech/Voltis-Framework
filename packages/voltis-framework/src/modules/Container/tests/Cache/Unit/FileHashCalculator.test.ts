import { describe, expect, test } from "bun:test";
import { FileHashCalculator } from "#voltis/modules/Container/Cache/FileHashCalculator";

describe("FileHashCalculator", () => {
    describe("calculateHash", () => {
        test("same input always produces the same 64-character hex SHA-256 hash", () => {
            const calculator = new FileHashCalculator();
            const source = "export class Foo {}\n";

            const firstHash = calculator.calculateHash(source);
            const secondHash = calculator.calculateHash(source);

            expect(firstHash).toBe(secondHash);
            expect(firstHash).toMatch(/^[0-9a-f]{64}$/);
        });

        test("different inputs produce different hashes", () => {
            const calculator = new FileHashCalculator();

            const firstHash = calculator.calculateHash("export class Foo {}\n");
            const secondHash = calculator.calculateHash("export class Bar {}\n");

            expect(firstHash).not.toBe(secondHash);
        });

        test("empty string produces a stable, non-empty hash", () => {
            const calculator = new FileHashCalculator();

            const hash = calculator.calculateHash("");

            expect(hash).toMatch(/^[0-9a-f]{64}$/);
            expect(hash).toBe(calculator.calculateHash(""));
        });

        test("handles very large inputs without throwing", () => {
            const calculator = new FileHashCalculator();
            const largeSource = "a".repeat(250_000);

            expect(() => calculator.calculateHash(largeSource)).not.toThrow();
            expect(calculator.calculateHash(largeSource)).toMatch(/^[0-9a-f]{64}$/);
        });
    });
});
