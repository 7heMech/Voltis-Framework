import { describe, expect, test } from "bun:test";
import { AppException } from "@voltis/modules/ExceptionHandling/AppException";

describe("AppException", () => {
    describe("construction", () => {
        test("creates an instance with the provided message", () => {
            const error = new AppException("Order already processed.");

            expect(error.message).toBe("Order already processed.");
        });

        test("name is set to 'AppException'", () => {
            const error = new AppException("msg");

            expect(error.name).toBe("AppException");
        });

        test("message defaults to an empty string when omitted", () => {
            const error = new AppException();

            expect(error.message).toBe("");
        });

        test("preserves the cause when provided", () => {
            const cause = new Error("Command handler not found.");
            const error = new AppException("Dispatch failed.", { cause });

            expect(error.cause).toBe(cause);
        });

        test("cause is undefined when not provided", () => {
            const error = new AppException("msg");

            expect(error.cause).toBeUndefined();
        });
    });

    describe("instanceof checks", () => {
        test("is an instance of AppException", () => {
            expect(new AppException()).toBeInstanceOf(AppException);
        });

        test("is an instance of Error", () => {
            expect(new AppException()).toBeInstanceOf(Error);
        });

        test("a subclass instance satisfies instanceof AppException — enabling catch-all handlers", () => {
            class OrderAlreadyProcessedException extends AppException
            {
                public readonly orderId: string;

                public constructor(orderId: string)
                {
                    super(`Order '${orderId}' has already been processed.`);
                    this.name = "OrderAlreadyProcessedException";
                    this.orderId = orderId;
                }
            }

            const error = new OrderAlreadyProcessedException("ord_123");

            // The key value of AppException as a base: any subclass satisfies
            // instanceof AppException, so a single catch-all handler registration
            // or instanceof check covers the entire application exception family.
            expect(error).toBeInstanceOf(AppException);
            expect(error).toBeInstanceOf(Error);
            expect(error.orderId).toBe("ord_123");
            expect(error.message).toBe("Order 'ord_123' has already been processed.");
        });

        test("is not an instance of DomainException", () => {
            // Application and domain exceptions are sibling hierarchies.
            // An AppException must not match a DomainException catch-all.
            const { DomainException } = require("@voltis/modules/ExceptionHandling/DomainException");
            const error = new AppException("msg");

            expect(error).not.toBeInstanceOf(DomainException);
        });
    });

    describe("cause chaining (wrapping infrastructure errors)", () => {
        test("cause is accessible and preserves the original error", () => {
            const cause = new Error("Message bus unreachable.");
            const appError = new AppException("Command dispatch failed.", { cause });

            expect(appError.cause).toBe(cause);
            expect((appError.cause as Error).message).toBe("Message bus unreachable.");
        });
    });
});
