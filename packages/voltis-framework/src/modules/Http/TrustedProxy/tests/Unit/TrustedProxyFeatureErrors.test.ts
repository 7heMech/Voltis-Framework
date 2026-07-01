import { describe, expect, test } from "bun:test";

import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { ConflictingForwardedHeadersException } from "@voltis/modules/Http/Exceptions/ConflictingForwardedHeadersException";
import { UntrustedHostException } from "@voltis/modules/Http/Exceptions/UntrustedHostException";
import { TrustedHostNotConfiguredError } from "@voltis/modules/Http/TrustedProxy/Errors/TrustedHostNotConfiguredError";
import { TrustedProxyError } from "@voltis/modules/Http/TrustedProxy/Errors/TrustedProxyError";
import { Result } from "@voltis/modules/Utilities/Result/Result";

/**
 * The trusted-proxy hardening feature introduces three new error/exception
 * classes that sit on two deliberately-different foundations:
 *
 *  - `UntrustedHostException` and `ConflictingForwardedHeadersException`
 *    extend `HttpException`. They are thrown by the HTTP kernel's
 *    forwarded-request firewall and must render as HTTP 400 responses with a
 *    stable machine-readable `code`, so userland exception handlers and API
 *    clients can branch on them.
 *
 *  - `TrustedHostNotConfiguredError` extends the trusted-proxy module's
 *    `Error` base (`TrustedProxyError`), NOT `HttpException`. It signals a
 *    *misconfiguration* (the app asked for a validated host but configured no
 *    allowlist), so it is a library/mechanism failure that doubles as a valid
 *    `Result.error` payload for `request.tryTrustedHost()`.
 *
 * These tests pin the contract for all three: the inheritance root (which
 * decides how each renders), the status code and machine `code`, the
 * minification-safe `displayName` / `this.name` pair, message defaulting and
 * preservation, `{ cause }` propagation, and — for the error variant — its
 * behaviour as a `Result` payload.
 */
describe("Trusted-proxy feature errors and exceptions", () => {
    describe("UntrustedHostException — thrown by the kernel host firewall (renders 400)", () => {
        test("is an instance of HttpException so global handler dispatch and HTTP rendering apply", () => {
            // Dispatch and the default HTTP renderer walk the prototype
            // chain; if this class ever stopped extending HttpException it
            // would render as a 500 instead of the intended 400.
            const exception = new UntrustedHostException();

            expect(exception).toBeInstanceOf(HttpException);
            expect(exception).toBeInstanceOf(Error);
        });

        test("carries statusCode 400 (Bad Request) — the documented firewall rejection status", () => {
            const exception = new UntrustedHostException();

            expect(exception.statusCode).toBe(400);
        });

        test("carries the machine-readable code \"untrusted_host\" so clients and handlers can branch on it", () => {
            // The `code` is the stable contract — message text may be
            // customised per call site, but `code` must not drift.
            const exception = new UntrustedHostException();

            expect(exception.code).toBe("untrusted_host");
        });

        test("exposes the readable name via static displayName and this.name (minification safety)", () => {
            // `displayName` survives identifier mangling because it is a
            // string literal; `this.name` is set in the constructor so a
            // logged/serialised instance also reads correctly. Both must
            // equal the source-code class name.
            const exception = new UntrustedHostException();

            expect(UntrustedHostException.displayName).toBe("UntrustedHostException");
            expect(exception.name).toBe("UntrustedHostException");
            expect(readConstructorName(UntrustedHostException)).toBe("UntrustedHostException");
        });

        test("its displayName shadows the HttpException base displayName (static override)", () => {
            // Regression guard for the static-shadowing contract: a subclass
            // must declare its own displayName so diagnostics never surface
            // the base "HttpException" for a concrete subclass instance.
            expect(UntrustedHostException.displayName).not.toBe(HttpException.displayName);
        });

        test("defaults to the \"Untrusted Host.\" message when none is supplied", () => {
            const exception = new UntrustedHostException();

            expect(exception.message).toBe("Untrusted Host.");
        });

        test("preserves a custom message verbatim when one is supplied", () => {
            // Userland handlers may rethrow with a spoofed-host detail; the
            // custom message must reach the response/log unchanged.
            const exception = new UntrustedHostException("Host 'evil.example' is not in the allowlist.");

            expect(exception.message).toBe("Host 'evil.example' is not in the allowlist.");
        });

        test("honours { cause } so the original failure is retained for the error chain", () => {
            const underlying = new Error("upstream detail");
            const exception = new UntrustedHostException("rejected", { cause: underlying });

            expect(exception.cause).toBe(underlying);
        });

        test("leaves cause undefined when no options object is passed", () => {
            // The base only assigns `cause` when `options?.cause !== undefined`,
            // so a plain construction must not fabricate a cause.
            const exception = new UntrustedHostException("rejected");

            expect(exception.cause).toBeUndefined();
        });

        test("leaves cause undefined for explicit { cause: undefined } — the !== undefined guard, not just an absent options object", () => {
            // Regression: the base guards with `options?.cause !== undefined`,
            // NOT a truthiness check. Passing an options object that explicitly
            // carries `cause: undefined` must behave identically to passing no
            // options at all — `.cause` stays undefined. A guard rewritten to
            // `options?.cause` (truthy) would behave the same here, but a guard
            // rewritten to "options object present" would wrongly assign and is
            // pinned out by this case.
            const exception = new UntrustedHostException("rejected", { cause: undefined });

            expect(exception.cause).toBeUndefined();
        });

        test("preserves an explicit empty-string message — the nullish-vs-falsy (?? not ||) message-default guard", () => {
            // Regression: the constructor defaults the message with
            // `message ?? "Untrusted Host."`. An empty string is a legitimate
            // caller-supplied message and must survive verbatim. Had the impl
            // used `message || "Untrusted Host."`, the empty string would be
            // silently replaced by the default — this case fails in that world.
            const exception = new UntrustedHostException("");

            expect(exception.message).toBe("");
        });

        test("assigns a non-Error cause verbatim — cause is unknown-typed, not constrained to Error", () => {
            // The options type is `{ cause?: unknown }`, so a raw string (or any
            // non-Error value) must be stored as-is rather than coerced or
            // dropped. Pins that the cause channel is value-transparent.
            const exception = new UntrustedHostException("m", { cause: "raw" });

            expect(exception.cause).toBe("raw");
        });
    });

    describe("ConflictingForwardedHeadersException — thrown in RFC 7239 mode on header conflict (renders 400)", () => {
        test("is an instance of HttpException so it renders as an HTTP response, not a 500", () => {
            const exception = new ConflictingForwardedHeadersException();

            expect(exception).toBeInstanceOf(HttpException);
            expect(exception).toBeInstanceOf(Error);
        });

        test("carries statusCode 400 (Bad Request) for the ambiguous-headers rejection", () => {
            const exception = new ConflictingForwardedHeadersException();

            expect(exception.statusCode).toBe(400);
        });

        test("carries the machine-readable code \"conflicting_forwarded_headers\"", () => {
            const exception = new ConflictingForwardedHeadersException();

            expect(exception.code).toBe("conflicting_forwarded_headers");
        });

        test("exposes the readable name via static displayName and this.name (minification safety)", () => {
            const exception = new ConflictingForwardedHeadersException();

            expect(ConflictingForwardedHeadersException.displayName).toBe("ConflictingForwardedHeadersException");
            expect(exception.name).toBe("ConflictingForwardedHeadersException");
            expect(readConstructorName(ConflictingForwardedHeadersException)).toBe(
                "ConflictingForwardedHeadersException"
            );
        });

        test("its displayName shadows the HttpException base displayName (static override)", () => {
            expect(ConflictingForwardedHeadersException.displayName).not.toBe(HttpException.displayName);
        });

        test("defaults to the \"Conflicting forwarded headers.\" message when none is supplied", () => {
            const exception = new ConflictingForwardedHeadersException();

            expect(exception.message).toBe("Conflicting forwarded headers.");
        });

        test("preserves a custom message verbatim when one is supplied", () => {
            const exception = new ConflictingForwardedHeadersException(
                "Forwarded and X-Forwarded-For both present from a trusted peer."
            );

            expect(exception.message).toBe(
                "Forwarded and X-Forwarded-For both present from a trusted peer."
            );
        });

        test("honours { cause } so the original failure is retained for the error chain", () => {
            const underlying = new Error("header parse detail");
            const exception = new ConflictingForwardedHeadersException("ambiguous", { cause: underlying });

            expect(exception.cause).toBe(underlying);
        });

        test("leaves cause undefined when no options object is passed", () => {
            const exception = new ConflictingForwardedHeadersException("ambiguous");

            expect(exception.cause).toBeUndefined();
        });

        test("leaves cause undefined for explicit { cause: undefined } — the !== undefined guard, not just an absent options object", () => {
            // Same `options?.cause !== undefined` guard as the host exception:
            // an explicit `cause: undefined` must not be assigned.
            const exception = new ConflictingForwardedHeadersException("ambiguous", { cause: undefined });

            expect(exception.cause).toBeUndefined();
        });

        test("preserves an explicit empty-string message — the nullish-vs-falsy (?? not ||) message-default guard", () => {
            // Regression: defaulting is `message ?? "Conflicting forwarded headers."`.
            // An empty string is a legitimate message and must survive; a `||`
            // default would silently swap it for the default text.
            const exception = new ConflictingForwardedHeadersException("");

            expect(exception.message).toBe("");
        });

        test("does not share its code with UntrustedHostException — the two firewall rejections are distinct", () => {
            // Both are 400s thrown by the same firewall, so the `code` is the
            // only signal that distinguishes a host rejection from a header
            // conflict. Guard that they never collapse to the same string.
            const headerConflict = new ConflictingForwardedHeadersException();
            const untrustedHost = new UntrustedHostException();

            expect(headerConflict.code).not.toBe(untrustedHost.code);
        });
    });

    describe("TrustedHostNotConfiguredError — misconfiguration signal (NOT an HttpException)", () => {
        test("extends the module's TrustedProxyError -> Error base, not HttpException", () => {
            // The inheritance root is the whole point of this class: extending
            // Error (not HttpException) is what makes it a valid Result.error
            // payload AND what makes an unhandled throw render as a 500
            // ("server misconfigured") rather than a client-facing 400.
            const error = new TrustedHostNotConfiguredError();

            expect(error).toBeInstanceOf(TrustedProxyError);
            expect(error).toBeInstanceOf(Error);
            expect(error).not.toBeInstanceOf(HttpException);
        });

        test("carries the machine-readable code \"trusted-host-not-configured\"", () => {
            // Note the kebab-case here, distinct from the snake_case codes on
            // the HttpException firewall rejections — pinned exactly so a
            // refactor that "normalises" casing surfaces as a failure.
            const error = new TrustedHostNotConfiguredError();

            expect(error.code).toBe("trusted-host-not-configured");
        });

        test("exposes the readable name via static displayName and this.name (minification safety)", () => {
            const error = new TrustedHostNotConfiguredError();

            expect(TrustedHostNotConfiguredError.displayName).toBe("TrustedHostNotConfiguredError");
            expect(error.name).toBe("TrustedHostNotConfiguredError");
            expect(readConstructorName(TrustedHostNotConfiguredError)).toBe("TrustedHostNotConfiguredError");
        });

        test("its displayName shadows the TrustedProxyError base displayName (static override)", () => {
            expect(TrustedHostNotConfiguredError.displayName).not.toBe(TrustedProxyError.displayName);
        });

        test("message mentions trustedHosts so the operator knows which config key to set", () => {
            // The message is the actionable part of a fail-loud
            // misconfiguration error; it must name the config key the
            // operator has to populate.
            const error = new TrustedHostNotConfiguredError();

            expect(error.message).toContain("trustedHosts");
        });

        test("honours { cause } so an underlying failure can be chained", () => {
            const underlying = new Error("config read detail");
            const error = new TrustedHostNotConfiguredError({ cause: underlying });

            expect(error.cause).toBe(underlying);
        });

        test("leaves cause undefined when constructed with no options", () => {
            const error = new TrustedHostNotConfiguredError();

            expect(error.cause).toBeUndefined();
        });

        test("leaves cause undefined for explicit { cause: undefined } — passing the undefined cause through the Error base must not surface a cause", () => {
            // The TrustedProxyError base forwards `options` straight to the
            // native Error constructor. Whether routed through the
            // `!== undefined` guard (HttpException family) or the native
            // ErrorOptions channel here, an explicit `cause: undefined` must
            // read back as undefined — never a fabricated cause.
            const error = new TrustedHostNotConfiguredError({ cause: undefined });

            expect(error.cause).toBeUndefined();
        });
    });

    describe("TrustedHostNotConfiguredError as a Result.error payload (request.tryTrustedHost contract)", () => {
        test("Result.error(...) produces an error result whose .ok is false", () => {
            // This is the contract `request.tryTrustedHost()` relies on: the
            // error must be a legal Result payload (an Error subclass), so the
            // caller can branch on .ok instead of catching a throw.
            const result = Result.error(new TrustedHostNotConfiguredError());

            expect(result.ok).toBe(false);
            expect(result.isError()).toBe(true);
            expect(result.isOk()).toBe(false);
        });

        test("the held .error is the TrustedHostNotConfiguredError instance, fully typed", () => {
            const error = new TrustedHostNotConfiguredError();
            const result = Result.error(error);

            expect(result.error).toBe(error);
            expect(result.error).toBeInstanceOf(TrustedHostNotConfiguredError);
        });

        test(".unwrap() re-throws the held TrustedHostNotConfiguredError (bridge back to the throw path)", () => {
            // unwrap() is the documented bridge: a caller that does not want
            // Result semantics collapses back into the exception path. The
            // assertion pins the exact class thrown, not merely "it throws" —
            // so a regression that wrapped or substituted the error surfaces.
            const result = Result.error(new TrustedHostNotConfiguredError());

            expect(() => result.unwrap()).toThrow(TrustedHostNotConfiguredError);
        });

        test(".unwrap() throws the SAME instance it holds, preserving identity and cause", () => {
            // Stronger than `toThrow(Class)`: identity must survive unwrap so
            // the original cause chain and message reach the handler unchanged.
            const underlying = new Error("config detail");
            const error = new TrustedHostNotConfiguredError({ cause: underlying });
            const result = Result.error(error);

            let thrown: unknown;
            try
            {
                result.unwrap();
            }
            catch (caught)
            {
                thrown = caught;
            }

            expect(thrown).toBe(error);
            expect((thrown as TrustedHostNotConfiguredError).cause).toBe(underlying);
        });

        test(".unwrapOr(fallback) returns the fallback without throwing for the error case", () => {
            // The non-throwing escape hatch: a caller that has a sane default
            // host should get it back instead of an exception. Annotated with
            // the real tryTrustedHost() call-site shape so `unwrapOr` sees an
            // `OkType` of `string` rather than the `never` that bare
            // `Result.error(...)` infers.
            const result: Result<string, TrustedHostNotConfiguredError> = Result.error(new TrustedHostNotConfiguredError());

            expect(result.unwrapOr("example.test")).toBe("example.test");
        });

        test(".unwrapOrElse(recover) invokes recover with the SAME held error instance and returns its output", () => {
            // The lazy-recovery escape hatch: on the error branch, `recover` is
            // called with the held error (so it can inspect the cause/code to
            // decide a fallback) and its return value becomes the result. Pins
            // identity of the argument — not merely "recover ran" — so a
            // regression that passed a wrapped or fresh error, or ignored the
            // recover output, surfaces.
            // Typed as the real `tryTrustedHost()` call site is — a
            // `Result<string, TrustedHostNotConfiguredError>` — so `recover`
            // returns the same host type the ok branch would carry.
            const error = new TrustedHostNotConfiguredError();
            const result: Result<string, TrustedHostNotConfiguredError> = Result.error(error);

            let received: unknown;
            const recovered = result.unwrapOrElse(function(caught: TrustedHostNotConfiguredError): string
            {
                received = caught;
                return `fallback:${caught.code}`;
            });

            expect(received).toBe(error);
            expect(recovered).toBe("fallback:trusted-host-not-configured");
        });

        test(".match(...) routes to the error branch and receives the typed error", () => {
            const result = Result.error(new TrustedHostNotConfiguredError());

            const outcome = result.match({
                ok: function(): string { return "unreachable"; },
                error: function(error: TrustedHostNotConfiguredError): string { return error.code; },
            });

            expect(outcome).toBe("trusted-host-not-configured");
        });
    });
});
