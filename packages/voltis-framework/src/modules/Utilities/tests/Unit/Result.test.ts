import { describe, expect, test } from "bun:test";
import { DomainException } from "@voltis/modules/ExceptionHandling/DomainException";
import { ErrResult, OkResult, Result } from "@voltis/modules/Utilities/Result";

// A representative Exception subclass — the documented convention is that
// Result.error holds an Exception (DomainException / AppException family),
// so most tests use this rather than a bare `Error` to exercise the
// realistic case.
class NotFoundException extends DomainException
{
    public readonly resourceId: string;

    public constructor(resourceId: string)
    {
        super(`Resource '${resourceId}' was not found.`);
        this.name = "NotFoundException";
        this.resourceId = resourceId;
    }
}

describe("Result", () => {
    describe("construction via Result.ok / Result.err", () => {
        test("Result.ok(value) produces an OkResult that exposes the value and a discriminant of true", () => {
            const result = Result.ok("hello");

            expect(result).toBeInstanceOf(OkResult);
            expect(result.ok).toBe(true);
            expect(result.value).toBe("hello");
            expect(result.error).toBeUndefined();
        });

        test("Result.err(error) produces an ErrResult that exposes the error and a discriminant of false", () => {
            const exception = new NotFoundException("user-42");
            const result = Result.err(exception);

            expect(result).toBeInstanceOf(ErrResult);
            expect(result.ok).toBe(false);
            expect(result.value).toBeUndefined();
            expect(result.error).toBe(exception);
        });

        test("the held exception is the exact same instance — Result.err must not clone or wrap", () => {
            // Identity matters: re-throwing via unwrap() must preserve the
            // stack trace and any framework metadata (displayName,
            // cause chain) so existing exception handlers see the
            // unmodified original.
            const exception = new NotFoundException("user-42");
            const result = Result.err(exception);

            expect(result.error).toBe(exception);
            expect(Object.is(result.error, exception)).toBe(true);
        });
    });

    describe("discriminant narrowing — if (result.ok)", () => {
        // Helpers that return the abstract Result type so the union
        // isn't collapsed to a single concrete class by TS inference —
        // otherwise the unreachable branch becomes `never` and the
        // narrowing assertion isn't exercised meaningfully.
        function lookupOk(value: string): Result<string, NotFoundException>
        {
            return Result.ok(value);
        }

        function lookupErr(id: string): Result<string, NotFoundException>
        {
            return Result.err(new NotFoundException(id));
        }

        test("the `ok` discriminant narrows `.value` to the parameterised OkType on the ok branch", () => {
            // The `ok` field is a `true` / `false` literal on each
            // subclass — TS treats Result<O, E> = OkResult | ErrResult
            // as a discriminated union, so the assignment below would
            // fail to compile if narrowing was broken.
            const result = lookupOk("hello");

            if (result.ok)
            {
                const narrowed: string = result.value;
                expect(narrowed).toBe("hello");
            }
            else
            {
                throw new Error("expected ok branch to be taken");
            }
        });

        test("the `ok` discriminant narrows `.error` to the parameterised ErrorType on the err branch", () => {
            const result = lookupErr("x");

            if (!result.ok)
            {
                const narrowed: NotFoundException = result.error;
                expect(narrowed.resourceId).toBe("x");
            }
            else
            {
                throw new Error("expected err branch to be taken");
            }
        });
    });

    describe("type predicates — isOk() / isErr()", () => {
        test("isOk() returns true on OkResult and narrows the type to OkResult", () => {
            const result: Result<number, NotFoundException> = Result.ok(42);

            expect(result.isOk()).toBe(true);
            expect(result.isErr()).toBe(false);

            if (result.isOk())
            {
                const narrowed: number = result.value;
                expect(narrowed).toBe(42);
            }
        });

        test("isErr() returns true on ErrResult and narrows the type to ErrResult", () => {
            const exception = new NotFoundException("y");
            const result: Result<number, NotFoundException> = Result.err(exception);

            expect(result.isErr()).toBe(true);
            expect(result.isOk()).toBe(false);

            if (result.isErr())
            {
                const narrowed: NotFoundException = result.error;
                expect(narrowed).toBe(exception);
            }
        });
    });

    describe("unwrap()", () => {
        test("returns the held value on OkResult", () => {
            const result = Result.ok("payload");

            expect(result.unwrap()).toBe("payload");
        });

        test("re-throws the held exception on ErrResult — bridging back into the framework exception system", () => {
            // This is the key integration point: a caller that doesn't
            // want Result semantics can call .unwrap() and the existing
            // exception handler dispatch will handle the throw exactly
            // as if the function had thrown directly.
            const exception = new NotFoundException("user-42");
            const result: Result<string, NotFoundException> = Result.err(exception);

            expect(() => result.unwrap()).toThrow(exception);
        });

        test("the thrown exception is the same identity, preserving stack and metadata", () => {
            const exception = new NotFoundException("user-42");
            const result: Result<string, NotFoundException> = Result.err(exception);

            try
            {
                result.unwrap();
                throw new Error("expected unwrap to throw");
            }
            catch (caught: unknown)
            {
                expect(caught).toBe(exception);
                expect(caught).toBeInstanceOf(NotFoundException);
                expect(caught).toBeInstanceOf(DomainException);
            }
        });
    });

    describe("unwrapOr() / unwrapOrElse()", () => {
        test("unwrapOr returns the held value on OkResult and ignores the fallback", () => {
            const result = Result.ok("payload");

            expect(result.unwrapOr("fallback")).toBe("payload");
        });

        test("unwrapOr returns the fallback on ErrResult", () => {
            const result: Result<string, NotFoundException> = Result.err(new NotFoundException("z"));

            expect(result.unwrapOr("fallback")).toBe("fallback");
        });

        test("unwrapOrElse returns the held value on OkResult without invoking the recover function", () => {
            let recovered = false;
            const result = Result.ok("payload");

            const output = result.unwrapOrElse(() => {
                recovered = true;
                return "should-not-run";
            });

            expect(output).toBe("payload");
            expect(recovered).toBe(false);
        });

        test("unwrapOrElse invokes the recover function with the held error on ErrResult", () => {
            const exception = new NotFoundException("z");
            const result: Result<string, NotFoundException> = Result.err(exception);

            const output = result.unwrapOrElse((error) => `recovered:${error.resourceId}`);

            expect(output).toBe("recovered:z");
        });
    });

    describe("map()", () => {
        test("transforms the held value on OkResult", () => {
            const result = Result.ok(3);

            const mapped = result.map((value) => value * 2);

            expect(mapped.ok).toBe(true);
            expect(mapped.unwrap()).toBe(6);
        });

        test("no-ops on ErrResult — the transform is never invoked and the same error is propagated", () => {
            // Skipping the transform is the whole point: map should
            // short-circuit on err so callers can chain transformations
            // without an `if` ladder.
            let calls = 0;
            const exception = new NotFoundException("z");
            const result: Result<number, NotFoundException> = Result.err(exception);

            const mapped = result.map((value) => {
                calls += 1;
                return value * 2;
            });

            expect(calls).toBe(0);
            expect(mapped.ok).toBe(false);
            expect(mapped.error).toBe(exception);
        });

        test("map on ErrResult returns the same instance — no allocation, no error mutation", () => {
            // Identity check: when there is nothing to transform, we
            // should not be allocating a fresh ErrResult. The held
            // error reference (and its identity) must survive the
            // no-op untouched.
            const result: Result<number, NotFoundException> = Result.err(new NotFoundException("z"));

            const mapped = result.map((value) => value * 2);

            expect(mapped).toBe(result as unknown as typeof mapped);
        });
    });

    describe("mapError()", () => {
        test("transforms the held error on ErrResult", () => {
            class WrappedException extends DomainException
            {
                public readonly inner: NotFoundException;

                public constructor(inner: NotFoundException)
                {
                    super(`Wrapped: ${inner.message}`);
                    this.name = "WrappedException";
                    this.inner = inner;
                }
            }

            const inner = new NotFoundException("z");
            const result: Result<number, NotFoundException> = Result.err(inner);

            const remapped = result.mapError((error) => new WrappedException(error));

            expect(remapped.ok).toBe(false);
            expect(remapped.error).toBeInstanceOf(WrappedException);
            expect(remapped.error?.inner).toBe(inner);
        });

        test("no-ops on OkResult — the transform is never invoked and the value flows through unchanged", () => {
            let calls = 0;
            const result = Result.ok("payload");

            const remapped = result.mapError(() => {
                calls += 1;
                return new NotFoundException("never");
            });

            expect(calls).toBe(0);
            expect(remapped.unwrap()).toBe("payload");
        });
    });

    describe("match()", () => {
        test("dispatches to the ok handler with the held value on OkResult", () => {
            const result: Result<number, NotFoundException> = Result.ok(7);

            const output = result.match({
                ok: (value) => `ok:${value}`,
                err: (error) => `err:${error.resourceId}`,
            });

            expect(output).toBe("ok:7");
        });

        test("dispatches to the err handler with the held error on ErrResult", () => {
            const result: Result<number, NotFoundException> = Result.err(new NotFoundException("z"));

            const output = result.match({
                ok: (value) => `ok:${value}`,
                err: (error) => `err:${error.resourceId}`,
            });

            expect(output).toBe("err:z");
        });
    });

    describe("adversarial value cases (per the internal testing rule)", () => {
        // The Ok slot accepts any value. These cases pin behaviour for
        // values that historically trip up "container types" — undefined,
        // null, and falsy primitives.

        test("Result.ok(undefined) is a valid OkResult — undefined is a legitimate held value, not an absent one", () => {
            // It would be a real bug to conflate "ok holding undefined"
            // with "err". The Ok/Err distinction is the discriminant;
            // the value's runtime shape is irrelevant.
            const result = Result.ok(undefined);

            expect(result.ok).toBe(true);
            expect(result.isOk()).toBe(true);
            expect(result.value).toBeUndefined();
            expect(result.unwrap()).toBeUndefined();
        });

        test("Result.ok(null) is a valid OkResult — null and undefined are both legitimate held values", () => {
            const result = Result.ok(null);

            expect(result.ok).toBe(true);
            expect(result.value).toBeNull();
            expect(result.unwrap()).toBeNull();
        });

        test("Result.ok(0) and Result.ok(false) — falsy primitives must not be confused with err", () => {
            // A naive `if (result.value)` would mistakenly route falsy
            // values to the err path. The discriminant must always be
            // `result.ok`, never `result.value` truthiness.
            const zeroResult = Result.ok(0);
            const falseResult = Result.ok(false);

            expect(zeroResult.ok).toBe(true);
            expect(zeroResult.value).toBe(0);
            expect(falseResult.ok).toBe(true);
            expect(falseResult.value).toBe(false);
        });

        test("Result.err accepts the base Error class — but the convention (documented in the rule file) is to use Exception subclasses", () => {
            // The constraint is `ErrorType extends Error` rather than
            // `extends DomainException` to allow gradual adoption and
            // interop with third-party libraries that throw plain
            // Error instances. The rule file documents that this
            // is the lower bound, not the recommended shape.
            const result = Result.err(new Error("plain"));

            expect(result.ok).toBe(false);
            expect(result.error.message).toBe("plain");
            expect(() => result.unwrap()).toThrow("plain");
        });
    });

    describe("chained transformations preserve narrowing through the pipeline", () => {
        test("map().map().mapError() chains compile and produce the expected final shape on the ok path", () => {
            const result: Result<number, NotFoundException> = Result.ok(2);

            const final = result
                .map((value) => value * 10)
                .map((value) => `value=${value}`)
                .mapError((error) => new NotFoundException(`wrapped:${error.resourceId}`));

            expect(final.ok).toBe(true);
            expect(final.unwrap()).toBe("value=20");
        });

        test("map().map().mapError() on an err short-circuits all maps and applies mapError exactly once", () => {
            let mapCalls = 0;
            const result: Result<number, NotFoundException> = Result.err(new NotFoundException("origin"));

            const final = result
                .map((value) => { mapCalls += 1; return value * 10; })
                .map((value) => { mapCalls += 1; return `value=${value}`; })
                .mapError((error) => new NotFoundException(`wrapped:${error.resourceId}`));

            expect(mapCalls).toBe(0);
            expect(final.ok).toBe(false);
            expect(final.error?.resourceId).toBe("wrapped:origin");
        });
    });
});
