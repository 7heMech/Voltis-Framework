import { describe, expect, test } from "bun:test";
import {
    ExceptionHandlerIndex,
    type ExceptionHandlerIndexEntry,
} from "@voltis/modules/ExceptionHandling/ExceptionHandlerIndex";
import { DuplicateExceptionMappingError } from "@voltis/modules/ExceptionHandling/DuplicateExceptionMappingError";

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------
//
// The index is channel-agnostic — it is parameterised over any handler
// constructor type. To prove this we deliberately use **plain marker
// classes** (not HTTP handlers) as the handler type. If the index were
// secretly coupled to HTTP, these tests would fail to compile.

class HandlerA { public static readonly tag = "A"; }
class HandlerB { public static readonly tag = "B"; }
class HandlerC { public static readonly tag = "C"; }

// Structural constructor type — admits all three test handlers without
// pinning the generic to a specific concrete class. Mirrors how the index
// is parameterised in production (over a base handler constructor that
// may have any number of concrete subclasses).
type FakeHandlerConstructor = new () => unknown;
type Entry = ExceptionHandlerIndexEntry<FakeHandlerConstructor>;

class RootError extends Error {}
class ChildError extends RootError {}
class GrandChildError extends ChildError {}
class SiblingError extends RootError {}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ExceptionHandlerIndex (channel-agnostic dispatch)", () => {
    describe("findHandlerFor — closest registered ancestor wins", () => {
        test("returns null when no entries are registered", () => {
            const index = new ExceptionHandlerIndex<FakeHandlerConstructor>([]);

            expect(index.findHandlerFor(new RootError())).toBeNull();
            expect(index.size).toBe(0);
        });

        test("matches an exact-class registration", () => {
            const entries: Entry[] = [
                { exceptions: [RootError], handler: HandlerA },
            ];
            const index = new ExceptionHandlerIndex(entries);

            expect(index.findHandlerFor(new RootError())).toBe(HandlerA);
        });

        test("matches a subclass via its base-class registration (single hop)", () => {
            const entries: Entry[] = [
                { exceptions: [RootError], handler: HandlerA },
            ];
            const index = new ExceptionHandlerIndex(entries);

            // ChildError extends RootError → walk hits RootError → HandlerA
            expect(index.findHandlerFor(new ChildError())).toBe(HandlerA);
        });

        test("matches a sub-subclass via a grandparent registration (multi-hop)", () => {
            const entries: Entry[] = [
                { exceptions: [RootError], handler: HandlerA },
            ];
            const index = new ExceptionHandlerIndex(entries);

            // GrandChildError → ChildError → RootError → HandlerA
            expect(index.findHandlerFor(new GrandChildError())).toBe(HandlerA);
        });

        test("specific class always beats base — registered specific first", () => {
            const entries: Entry[] = [
                { exceptions: [ChildError], handler: HandlerB },
                { exceptions: [RootError],  handler: HandlerA },
            ];
            const index = new ExceptionHandlerIndex(entries);

            expect(index.findHandlerFor(new ChildError())).toBe(HandlerB);
            expect(index.findHandlerFor(new RootError())).toBe(HandlerA);
        });

        test("specific class always beats base — registered base first (registration order does not matter)", () => {
            // The interesting case. Under any first-match-wins scheme the
            // base-class entry would shadow the specific one when listed
            // first. The prototype walk must dispatch by closest ancestor
            // regardless of order.
            const entries: Entry[] = [
                { exceptions: [RootError],  handler: HandlerA },
                { exceptions: [ChildError], handler: HandlerB },
            ];
            const index = new ExceptionHandlerIndex(entries);

            expect(index.findHandlerFor(new ChildError())).toBe(HandlerB);
            expect(index.findHandlerFor(new RootError())).toBe(HandlerA);
        });

        test("siblings of a registered class do not cross-match", () => {
            const entries: Entry[] = [
                { exceptions: [ChildError], handler: HandlerB },
            ];
            const index = new ExceptionHandlerIndex(entries);

            // SiblingError extends RootError, not ChildError. Walk goes
            // SiblingError → RootError → Error → null. ChildError is not
            // anywhere in that chain, so no match.
            expect(index.findHandlerFor(new SiblingError())).toBeNull();
        });

        test("multi-class entry: every listed class maps to the same handler", () => {
            const entries: Entry[] = [
                { exceptions: [RootError, SiblingError], handler: HandlerA },
            ];
            const index = new ExceptionHandlerIndex(entries);

            expect(index.findHandlerFor(new RootError())).toBe(HandlerA);
            expect(index.findHandlerFor(new SiblingError())).toBe(HandlerA);
            expect(index.size).toBe(2);
        });

        test("returns null for non-object thrown values", () => {
            const entries: Entry[] = [
                { exceptions: [Error], handler: HandlerA },
            ];
            const index = new ExceptionHandlerIndex(entries);

            // Realistic but odd: `throw "x"`, `throw 42`, `throw null`,
            // `throw undefined`. None have a meaningful constructor for
            // our purposes — the index bows out cleanly.
            expect(index.findHandlerFor("string thrown")).toBeNull();
            expect(index.findHandlerFor(42)).toBeNull();
            expect(index.findHandlerFor(null)).toBeNull();
            expect(index.findHandlerFor(undefined)).toBeNull();
        });

        test("plain Error instance matches a registration on Error itself", () => {
            // Sanity check: a bare `new Error()` is the most generic case
            // and must match the catch-all `[Error]` mapping when present.
            const entries: Entry[] = [
                { exceptions: [Error], handler: HandlerA },
            ];
            const index = new ExceptionHandlerIndex(entries);

            expect(index.findHandlerFor(new Error("plain"))).toBe(HandlerA);
        });
    });

    describe("duplicate detection at construction (boot-time)", () => {
        test("throws DuplicateExceptionMappingError when the same class is mapped to two different handlers across entries", () => {
            const entries: Entry[] = [
                { exceptions: [RootError], handler: HandlerA },
                { exceptions: [RootError], handler: HandlerB },
            ];

            expect(() => new ExceptionHandlerIndex(entries)).toThrow(DuplicateExceptionMappingError);
        });

        test("throws when the same class is mapped twice within a single multi-class entry", () => {
            const entries: Entry[] = [
                { exceptions: [RootError, RootError], handler: HandlerA },
            ];

            expect(() => new ExceptionHandlerIndex(entries)).toThrow(DuplicateExceptionMappingError);
        });

        test("throws even when both entries point at the same handler — every duplicate is rejected", () => {
            const entries: Entry[] = [
                { exceptions: [RootError], handler: HandlerA },
                { exceptions: [RootError], handler: HandlerA },
            ];

            expect(() => new ExceptionHandlerIndex(entries)).toThrow(DuplicateExceptionMappingError);
        });

        test("error names the conflicting class, the existing handler, and the conflicting handler", () => {
            const entries: Entry[] = [
                { exceptions: [RootError], handler: HandlerA },
                { exceptions: [RootError], handler: HandlerC },
            ];

            try
            {
                new ExceptionHandlerIndex(entries);
                throw new Error("Expected DuplicateExceptionMappingError to be thrown.");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(DuplicateExceptionMappingError);

                const duplicate = error as DuplicateExceptionMappingError;
                expect(duplicate.exceptionName).toBe("RootError");
                expect(duplicate.existingHandlerName).toBe("HandlerA");
                expect(duplicate.conflictingHandlerName).toBe("HandlerC");
            }
        });

        test("a base class and one of its subclasses can both be registered (NOT a duplicate)", () => {
            // Under the dispatch rule, this is the most common shape: a
            // catch-all on the base + specific overrides on subclasses.
            // Construction must succeed.
            const entries: Entry[] = [
                { exceptions: [RootError],  handler: HandlerA },
                { exceptions: [ChildError], handler: HandlerB },
            ];

            expect(() => new ExceptionHandlerIndex(entries)).not.toThrow();

            const index = new ExceptionHandlerIndex(entries);
            expect(index.size).toBe(2);
        });
    });

    describe("a thrown value whose class cannot be read", () => {
        test("finds no handler, rather than throwing, when its constructor getter throws or it is a revoked proxy", () => {
            // Regression: the walk read `constructor` straight off the thrown
            // value, so a getter that threw became a failure of dispatch.
            const index = new ExceptionHandlerIndex<FakeHandlerConstructor>([{ exceptions: [Error], handler: HandlerA }]);
            const constructorGetterThrows = Object.defineProperty({}, "constructor", {
                get: function(): unknown
                {
                    throw new Error("constructor getter refused");
                },
            });
            const { proxy, revoke } = Proxy.revocable({}, {});

            revoke();

            expect(index.findHandlerFor(constructorGetterThrows)).toBeNull();
            expect(index.findHandlerFor(proxy)).toBeNull();
        });

        test("finds no handler, rather than throwing, when its constructor is a revoked proxy, whose prototype cannot be read", () => {
            // Regression: the walk read each class's prototype unguarded, so a
            // constructor that was a revoked proxy threw out of dispatch.
            const index = new ExceptionHandlerIndex<FakeHandlerConstructor>([{ exceptions: [Error], handler: HandlerA }]);
            const { proxy: revokedConstructor, revoke } = Proxy.revocable(function RevokedConstructor(): void {}, {});

            revoke();

            expect(index.findHandlerFor({ constructor: revokedConstructor })).toBeNull();
        });

        test("finds no handler for a prototype-less object, which has no class at all", () => {
            const index = new ExceptionHandlerIndex<FakeHandlerConstructor>([{ exceptions: [Error], handler: HandlerA }]);

            expect(index.findHandlerFor(Object.create(null))).toBeNull();
        });
    });
});
