import { describe, expect, test } from "bun:test";
import { DomainException } from "#voltis/modules/ExceptionHandling/DomainException";

describe("DomainException", () => {
    describe("construction", () => {
        test("creates an instance with the provided message", () => {
            const error = new DomainException("Insufficient stock.");

            expect(error.message).toBe("Insufficient stock.");
        });

        test("name is set to 'DomainException'", () => {
            const error = new DomainException("msg");

            expect(error.name).toBe("DomainException");
        });

        test("message defaults to an empty string when omitted", () => {
            const error = new DomainException();

            expect(error.message).toBe("");
        });

        test("preserves the cause when provided", () => {
            const cause = new Error("Database connection refused.");
            const error = new DomainException("Could not load stock.", { cause });

            expect(error.cause).toBe(cause);
        });

        test("cause is undefined when not provided", () => {
            const error = new DomainException("msg");

            expect(error.cause).toBeUndefined();
        });
    });

    describe("instanceof checks", () => {
        test("is an instance of DomainException", () => {
            expect(new DomainException()).toBeInstanceOf(DomainException);
        });

        test("is an instance of Error", () => {
            expect(new DomainException()).toBeInstanceOf(Error);
        });

        test("a subclass instance satisfies instanceof DomainException — enabling catch-all handlers", () => {
            class InsufficientStockException extends DomainException
            {
                public readonly available: number;

                public constructor(available: number)
                {
                    super(`Only ${available} unit(s) in stock.`);
                    this.name = "InsufficientStockException";
                    this.available = available;
                }
            }

            const error = new InsufficientStockException(3);

            // The key value of DomainException as a base: any subclass satisfies
            // instanceof DomainException, so a single catch-all handler registration
            // or instanceof check covers the entire domain exception family.
            expect(error).toBeInstanceOf(DomainException);
            expect(error).toBeInstanceOf(Error);
            expect(error.available).toBe(3);
            expect(error.message).toBe("Only 3 unit(s) in stock.");
        });

        test("is not an instance of AppException", () => {
            // Domain and application exceptions are sibling hierarchies.
            // A DomainException must not match an AppException catch-all.
            const { AppException } = require("#voltis/modules/ExceptionHandling/AppException");
            const error = new DomainException("msg");

            expect(error).not.toBeInstanceOf(AppException);
        });
    });

    describe("cause chaining (wrapping infrastructure errors)", () => {
        test("cause is accessible and preserves the original stack", () => {
            const dbError = new Error("ECONNREFUSED — database unavailable");
            const domainError = new DomainException("Failed to check stock.", { cause: dbError });

            expect(domainError.cause).toBe(dbError);
            expect((domainError.cause as Error).message).toBe("ECONNREFUSED — database unavailable");
        });
    });
});
