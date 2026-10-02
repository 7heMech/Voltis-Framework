import { describe, expect, test } from "bun:test";
import { CircularDependencyDetector } from "@voltis/modules/Container/CircularDependencyDetector";
import type { InFlightResolution } from "@voltis/modules/Container/Types/InFlightResolution";

/** A construction `originatingDetector`'s resolution has in flight, as the resolver records it. */
function inFlightConstructionOf(resolutionKey: string, originatingDetector: CircularDependencyDetector): InFlightResolution
{
    return {
        resolutionKey: resolutionKey,
        settlement: Promise.resolve(),
        originatingDetector: originatingDetector,
    };
}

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

    describe("waiting on another resolution's in-flight construction", () => {
        // Each detector stands for one top-level resolution. A resolution
        // enters a key before it finds that key in flight elsewhere, so
        // every waiter below has entered the key it is about to wait on.

        test("a wait on a resolution that is itself waiting on nothing is allowed", () => {
            const waitingResolution = new CircularDependencyDetector();
            const constructingResolution = new CircularDependencyDetector();
            constructingResolution.enter("Mailer");
            waitingResolution.enter("Mailer");

            expect(() => waitingResolution.beginWaitingOn(inFlightConstructionOf("Mailer", constructingResolution))).not.toThrow();
        });

        test("a wait that closes a cycle between two resolutions throws, with the path stitched across both", () => {
            // X constructs A and waits on B, which Y is constructing; Y,
            // constructing B, now needs A. Neither stack holds the cycle.
            const resolutionX = new CircularDependencyDetector();
            const resolutionY = new CircularDependencyDetector();
            resolutionX.enter("A");
            resolutionY.enter("B");
            resolutionX.enter("B");
            resolutionX.beginWaitingOn(inFlightConstructionOf("B", resolutionY));
            resolutionY.enter("A");

            expect(() => resolutionY.beginWaitingOn(inFlightConstructionOf("A", resolutionX))).toThrow(
                "Circular dependency detected while resolving services: B -> A -> B"
            );
        });

        test("a cycle that closes through a third resolution is refused, with the full path through all three", () => {
            // X waits on Y's B, Y waits on Z's C, and Z now needs X's A.
            const resolutionX = new CircularDependencyDetector();
            const resolutionY = new CircularDependencyDetector();
            const resolutionZ = new CircularDependencyDetector();
            resolutionX.enter("A");
            resolutionY.enter("B");
            resolutionZ.enter("C");
            resolutionX.enter("B");
            resolutionX.beginWaitingOn(inFlightConstructionOf("B", resolutionY));
            resolutionY.enter("C");
            resolutionY.beginWaitingOn(inFlightConstructionOf("C", resolutionZ));
            resolutionZ.enter("A");

            expect(() => resolutionZ.beginWaitingOn(inFlightConstructionOf("A", resolutionX))).toThrow(
                "Circular dependency detected while resolving services: C -> A -> B -> C"
            );
        });

        test("waiting on a resolution that waits on a third, unrelated one is allowed — only a path back to the waiter is a cycle", () => {
            const resolutionX = new CircularDependencyDetector();
            const resolutionY = new CircularDependencyDetector();
            const resolutionZ = new CircularDependencyDetector();
            resolutionX.enter("A");
            resolutionY.enter("B");
            resolutionZ.enter("C");
            resolutionY.enter("C");
            resolutionY.beginWaitingOn(inFlightConstructionOf("C", resolutionZ));
            resolutionX.enter("B");

            expect(() => resolutionX.beginWaitingOn(inFlightConstructionOf("B", resolutionY))).not.toThrow();
        });

        test("once a resolution stops waiting, the reverse wait no longer closes a cycle", () => {
            const resolutionX = new CircularDependencyDetector();
            const resolutionY = new CircularDependencyDetector();
            resolutionX.enter("A");
            resolutionY.enter("B");
            resolutionX.enter("B");
            const constructionOfB = inFlightConstructionOf("B", resolutionY);
            resolutionX.beginWaitingOn(constructionOfB);
            resolutionX.endWaitingOn(constructionOfB);
            resolutionX.exit("B");
            resolutionY.enter("A");

            expect(() => resolutionY.beginWaitingOn(inFlightConstructionOf("A", resolutionX))).not.toThrow();
        });
    });
});
