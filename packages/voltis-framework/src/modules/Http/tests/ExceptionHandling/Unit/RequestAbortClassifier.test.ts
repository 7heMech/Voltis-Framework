import { describe, expect, test } from "bun:test";

import { RequestAbortClassifier } from "#voltis/modules/Http/ExceptionHandling/RequestAbortClassifier";
import { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";

/**
 * How the kernel, the controller action invoker and the stream engine
 * tell a request's abort unwinding its handler apart from a failure of
 * the handler's own, and the graceful-shutdown drain and the end of a
 * streamed response's session apart from a client that left: the same
 * abort reads the same way wherever it surfaces, and an unrelated error
 * thrown after an abort is still a throw.
 */

/** A request signal that has not fired. */
function liveSignal(): AbortSignal
{
    return RequestAbortBroker.standalone().signal;
}

/** A request signal fired by the client leaving. */
function disconnectedSignal(): AbortSignal
{
    const broker = RequestAbortBroker.standalone();
    broker.abortForClientDisconnect();
    return broker.signal;
}

/** A request signal fired by the shutdown drain. */
function shutdownSignal(): AbortSignal
{
    const broker = RequestAbortBroker.standalone();
    broker.abortForServerShutdown();
    return broker.signal;
}

/** A request signal fired because the session its response was streamed for ended. */
function sessionEndedSignal(): AbortSignal
{
    const broker = RequestAbortBroker.standalone();
    broker.abortForSessionEnd();
    return broker.signal;
}

describe("RequestAbortClassifier", () => {
    describe("isRequestAbortError: the request's abort unwinding the handler", () => {
        test("nothing is an abort unwind while the signal has not fired, an AbortError included", () => {
            const signal = liveSignal();

            expect(RequestAbortClassifier.isRequestAbortError(new DOMException("aborted", "AbortError"), signal)).toBe(false);
            expect(RequestAbortClassifier.isRequestAbortError(signal.reason, signal)).toBe(false);
        });

        test("the signal's own reason is one, as an upstream call aborted with the signal rejects with it", () => {
            const signal = disconnectedSignal();

            expect(RequestAbortClassifier.isRequestAbortError(signal.reason, signal)).toBe(true);
        });

        test("a reason that is no DOMException is one too, when it is the signal's own", () => {
            const broker = RequestAbortBroker.standalone();
            const upstreamReason = new Error("upstream cancelled");
            broker.abort(upstreamReason);

            expect(RequestAbortClassifier.isRequestAbortError(upstreamReason, broker.signal)).toBe(true);
        });

        test("any AbortError-named DOMException is one once the signal has fired, as a library's own abort error is", () => {
            expect(RequestAbortClassifier.isRequestAbortError(new DOMException("fetch aborted", "AbortError"), disconnectedSignal())).toBe(true);
        });

        test.each([
            ["an ordinary Error", new Error("handler failed")],
            ["a DOMException with another name", new DOMException("took too long", "TimeoutError")],
            ["a plain object named AbortError, which is no DOMException", { name: "AbortError", message: "aborted" }],
            ["null", null],
        ])("%s thrown after the signal fired is the handler's own failure", (_, thrown) => {
            expect(RequestAbortClassifier.isRequestAbortError(thrown, disconnectedSignal())).toBe(false);
        });
    });

    describe("isServerShutdownAbort: told by identity with the drain's shared reason", () => {
        test("the shutdown drain's abort", () => {
            expect(RequestAbortClassifier.isServerShutdownAbort(shutdownSignal())).toBe(true);
        });

        test("a client disconnect, a heartbeat failure and an unfired signal are not", () => {
            const heartbeatBroker = RequestAbortBroker.standalone();
            heartbeatBroker.abortForHeartbeatFailure();

            expect(RequestAbortClassifier.isServerShutdownAbort(disconnectedSignal())).toBe(false);
            expect(RequestAbortClassifier.isServerShutdownAbort(heartbeatBroker.signal)).toBe(false);
            expect(RequestAbortClassifier.isServerShutdownAbort(liveSignal())).toBe(false);
        });

        test("a look-alike reason with the drain's name and message is not: only the shared reason itself is", () => {
            const broker = RequestAbortBroker.standalone();
            broker.abort(new DOMException(RequestAbortBroker.serverShutdownReason.message, "AbortError"));

            expect(RequestAbortClassifier.isServerShutdownAbort(broker.signal)).toBe(false);
        });
    });

    describe("isSessionEndAbort: told by identity with the session-ended shared reason", () => {
        test("a streamed response's session ending", () => {
            expect(RequestAbortClassifier.isSessionEndAbort(sessionEndedSignal())).toBe(true);
        });

        test("a client disconnect, the shutdown drain, a heartbeat failure and an unfired signal are not", () => {
            const heartbeatBroker = RequestAbortBroker.standalone();
            heartbeatBroker.abortForHeartbeatFailure();

            expect(RequestAbortClassifier.isSessionEndAbort(disconnectedSignal())).toBe(false);
            expect(RequestAbortClassifier.isSessionEndAbort(shutdownSignal())).toBe(false);
            expect(RequestAbortClassifier.isSessionEndAbort(heartbeatBroker.signal)).toBe(false);
            expect(RequestAbortClassifier.isSessionEndAbort(liveSignal())).toBe(false);
        });

        test("a look-alike reason with the session-ended name and message is not: only the shared reason itself is", () => {
            const broker = RequestAbortBroker.standalone();
            broker.abort(new DOMException(RequestAbortBroker.sessionEndedReason.message, "AbortError"));

            expect(RequestAbortClassifier.isSessionEndAbort(broker.signal)).toBe(false);
        });

        test("a session's ending is not read as the shutdown drain", () => {
            expect(RequestAbortClassifier.isServerShutdownAbort(sessionEndedSignal())).toBe(false);
        });

        test("its reason is an AbortError the handler's unwind is recognised by, as every abort's is", () => {
            const signal = sessionEndedSignal();

            expect(RequestAbortClassifier.isRequestAbortError(signal.reason, signal)).toBe(true);
        });
    });

    describe("abortFailureReason: why a fired signal failed the request's scope", () => {
        test("a streamed response's session ending is session-ended, apart from the shutdown drain and the client leaving", () => {
            expect([
                RequestAbortClassifier.abortFailureReason(sessionEndedSignal()),
                RequestAbortClassifier.abortFailureReason(shutdownSignal()),
                RequestAbortClassifier.abortFailureReason(disconnectedSignal()),
            ]).toEqual(["session-ended", "shutdown", "disconnected"]);
        });

        test("the shutdown drain is shutdown", () => {
            expect(RequestAbortClassifier.abortFailureReason(shutdownSignal())).toBe("shutdown");
        });

        test("every other abort — the client leaving, a failed heartbeat, an abort with a reason of the caller's own — is disconnected", () => {
            const heartbeatBroker = RequestAbortBroker.standalone();
            heartbeatBroker.abortForHeartbeatFailure();
            const callerBroker = RequestAbortBroker.standalone();
            callerBroker.abort(new Error("upstream cancelled"));

            expect(RequestAbortClassifier.abortFailureReason(disconnectedSignal())).toBe("disconnected");
            expect(RequestAbortClassifier.abortFailureReason(heartbeatBroker.signal)).toBe("disconnected");
            expect(RequestAbortClassifier.abortFailureReason(callerBroker.signal)).toBe("disconnected");
        });
    });

    describe("failureReasonForThrow: why a handler's throw failed the request's scope", () => {
        test("the request's abort unwinding the handler carries the abort's reason", () => {
            const disconnected = disconnectedSignal();
            const shutdown = shutdownSignal();

            expect(RequestAbortClassifier.failureReasonForThrow(disconnected.reason, disconnected)).toBe("disconnected");
            expect(RequestAbortClassifier.failureReasonForThrow(shutdown.reason, shutdown)).toBe("shutdown");
        });

        test("a producer unwound by its session's ending carries session-ended, and an unrelated error thrown after it is still a throw", () => {
            const sessionEnded = sessionEndedSignal();

            expect(RequestAbortClassifier.failureReasonForThrow(sessionEnded.reason, sessionEnded)).toBe("session-ended");
            expect(RequestAbortClassifier.failureReasonForThrow(new Error("the producer's own fault"), sessionEnded)).toBe("threw");
        });

        test("an unrelated error is a throw, whether or not the signal has fired", () => {
            expect(RequestAbortClassifier.failureReasonForThrow(new Error("handler failed"), disconnectedSignal())).toBe("threw");
            expect(RequestAbortClassifier.failureReasonForThrow(new Error("handler failed"), liveSignal())).toBe("threw");
        });
    });

    test("carries the minification-safe displayName", () => {
        expect(RequestAbortClassifier.displayName).toBe("RequestAbortClassifier");
    });
});
