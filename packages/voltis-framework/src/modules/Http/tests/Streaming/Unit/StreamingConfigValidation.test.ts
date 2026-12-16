import { afterEach, describe, expect, test } from "bun:test";
import { HttpFrameworkModule } from "#voltis/modules/Http/HttpFrameworkModule";
import { InvalidHeartbeatIntervalError } from "#voltis/modules/Http/Streaming/Errors/InvalidHeartbeatIntervalError";
import { HttpStreamingError } from "#voltis/modules/Http/Streaming/Errors/HttpStreamingError";
import { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Boot-time validation of the OPTIONAL `http.streaming` block. Streaming
 * introduces no new required config file — the block nests inside the
 * already-required `config/http.ts` — but a PRESENT
 * `streaming.heartbeatIntervalMs` must be a whole number >= 0 (0 disables
 * heartbeats) or the boot fails loud with {@link InvalidHeartbeatIntervalError}
 * rather than surfacing later as broken SSE keep-alives.
 *
 * Harness mirrors the maxBodySize / bracketExpansion validation suites in
 * `Http/tests/Unit/HttpFrameworkModule.test.ts`: install a hand-built config
 * repository, drive `register()` directly on a fresh test container.
 */
function registerWithStreamingBlock(streaming: unknown): void
{
    const repository = new ConfigRepository();

    // A valid maxBodySize is required by an EARLIER validator in register(),
    // so every streaming fixture must carry one or the body-size check fires
    // first and masks the heartbeat path under test.
    const httpConfig: Record<string, unknown> = { maxBodySize: 16777216, trustedProxies: "" };

    if (streaming !== undefined)
    {
        httpConfig["streaming"] = streaming;
    }

    repository.set("http", httpConfig);
    installTestConfigRepository(repository);
    new HttpFrameworkModule().register(createTestServiceContainer());
}

afterEach(() => {
    clearGlobalConfigState();
});

describe("HttpFrameworkModule.register() — http.streaming.heartbeatIntervalMs validation", () => {
    describe("rejections — fail-loud at boot", () => {
        test.each([
            ["a negative interval", -5, "-5"],
            ["a fractional interval", 1.5, "1.5"],
            ["NaN", Number.NaN, "NaN"],
            ["positive Infinity", Number.POSITIVE_INFINITY, "Infinity"],
            ["negative Infinity", Number.NEGATIVE_INFINITY, "-Infinity"],
        ])(
            "rejects %s with InvalidHeartbeatIntervalError naming 'http.streaming.heartbeatIntervalMs' — the boot-time config branch, not the eventStream-option one",
            (_label, badInterval, rendered) => {
                const build = (): void =>
                {
                    registerWithStreamingBlock({ heartbeatIntervalMs: badInterval });
                };

                expect(build).toThrow(InvalidHeartbeatIntervalError);
                // Pins WHICH source phrase fired: the config-file validator.
                // The per-route eventStream() option throws the same class
                // but names "The 'heartbeatIntervalMs' eventStream option".
                expect(build).toThrow("The 'http.streaming.heartbeatIntervalMs' config value");
                expect(build).toThrow(`but got ${rendered}.`);
            }
        );

        test("rejects a numeric STRING — env coercion owns string-to-number conversion, config must arrive typed — and the offender is single-quoted", () => {
            const build = (): void =>
            {
                registerWithStreamingBlock({ heartbeatIntervalMs: "15000" });
            };

            expect(build).toThrow(InvalidHeartbeatIntervalError);
            expect(build).toThrow("The 'http.streaming.heartbeatIntervalMs' config value");
            expect(build).toThrow("but got '15000'.");
        });

        test("the thrown error is an HttpStreamingError family member with its stable code and never mentions the eventStream option", () => {
            let thrown: unknown;

            try
            {
                registerWithStreamingBlock({ heartbeatIntervalMs: -5 });
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(InvalidHeartbeatIntervalError);
            // Prototype-chain dispatch relies on the family base, so a
            // userland { exceptions: [HttpStreamingError] } registration
            // must catch this boot failure too.
            expect(thrown).toBeInstanceOf(HttpStreamingError);
            expect(thrown).toBeInstanceOf(Error);

            const heartbeatError = thrown as InvalidHeartbeatIntervalError;
            expect(heartbeatError.code).toBe("http-invalid-heartbeat-interval");
            expect(heartbeatError.name).toBe("InvalidHeartbeatIntervalError");
            expect(InvalidHeartbeatIntervalError.displayName).toBe("InvalidHeartbeatIntervalError");
            expect(heartbeatError.message).not.toContain("eventStream option");
        });
    });

    describe("acceptance", () => {
        test("0 is valid — the explicit heartbeats-disabled opt-out, not a malformed value", () => {
            expect(() => registerWithStreamingBlock({ heartbeatIntervalMs: 0 })).not.toThrow();
        });

        test("the framework default of 15000 is valid when spelled out in config", () => {
            expect(() => registerWithStreamingBlock({ heartbeatIntervalMs: 15000 })).not.toThrow();
        });

        test("1 millisecond is valid — the floor is 'whole and non-negative', not a framework-imposed minimum", () => {
            expect(() => registerWithStreamingBlock({ heartbeatIntervalMs: 1 })).not.toThrow();
        });

        test("an entirely absent streaming block registers cleanly — streaming adds no new required config", () => {
            expect(() => registerWithStreamingBlock(undefined)).not.toThrow();
        });

        test("a present but empty streaming block registers cleanly — heartbeatIntervalMs itself is optional", () => {
            expect(() => registerWithStreamingBlock({})).not.toThrow();
        });
    });
});
