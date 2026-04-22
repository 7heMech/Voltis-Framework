import { describe, expect, test } from "bun:test";
import { CircularDependencyDetector } from "@voltis/modules/Container/CircularDependencyDetector";

describe("CircularDependencyDetector", () => {
    describe("enter and exit", () => {
        test("allows distinct keys to be entered and exited in LIFO order", () => {
            const detector = new CircularDependencyDetector();

            expect(() => {
                detector.enter("Alpha");
                detector.enter("Beta");
                detector.enter("Gamma");
                detector.exit("Gamma");
                detector.exit("Beta");
                detector.exit("Alpha");
            }).not.toThrow();
        });

        test("detects an immediate self-cycle and includes the cycle path", () => {
            const detector = new CircularDependencyDetector();
            detector.enter("UserService");

            expect(() => detector.enter("UserService")).toThrow(
                "Circular dependency detected while resolving services: UserService -> UserService"
            );
        });

        test("detects a multi-step cycle and reports the full path", () => {
            const detector = new CircularDependencyDetector();
            detector.enter("A");
            detector.enter("B");
            detector.enter("C");

            expect(() => detector.enter("A")).toThrow(
                "Circular dependency detected while resolving services: A -> B -> C -> A"
            );
        });
    });

    describe("stack imbalance protection", () => {
        test("exit with the wrong key throws with a clear message", () => {
            const detector = new CircularDependencyDetector();
            detector.enter("Outer");
            detector.enter("Inner");

            expect(() => detector.exit("Outer")).toThrow(
                "Circular dependency detector stack imbalance: expected to exit 'Outer' but top of stack was 'Inner'."
            );
        });

        test("exit on an empty stack throws a stack imbalance error mentioning empty", () => {
            const detector = new CircularDependencyDetector();

            expect(() => detector.exit("A")).toThrow(
                "Circular dependency detector stack imbalance: expected to exit 'A' but top of stack was '<empty>'."
            );
        });
    });
});
