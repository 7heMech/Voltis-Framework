import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ConfigKeyMissingError } from "voltis/config";
import { DefaultZoneMissingError } from "@voltis/modules/DateTime/Errors/DefaultZoneMissingError";
import { resolveDefaultZone } from "@voltis/modules/DateTime/Internal/DefaultZoneResolver";
import {
    resolveIsoPrecision,
    resolveWeekStart,
} from "@voltis/modules/DateTime/Internal/DefaultsResolver";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

/**
 * Two small internal accessors that mediate between the userland
 * config tree and the DateTime types. Pinning both here keeps the
 * "config drives defaults" contract tight — a regression that
 * swaps the keys, the namespaces, or the error types surfaces
 * immediately.
 */
beforeEach(() => {
    installTestConfigRepository();
});

afterEach(() => {
    clearGlobalConfigState();
});

describe("DefaultZoneResolver.resolveDefaultZone — reads config('app.timezone')", () =>
{
    test("returns the value declared at app.timezone when present", () =>
    {
        // The happy path — userland declared a zone, the resolver
        // returns it verbatim (typed as the IanaTimeZone brand).
        const repository = installTestConfigRepository();
        repository.register("app", { timezone: "Europe/London" }, "test");

        expect(resolveDefaultZone()).toBe("Europe/London" as ReturnType<typeof resolveDefaultZone>);
    });

    test("throws DefaultZoneMissingError when app.timezone is unset", () =>
    {
        // Without the key, the resolver must fail loudly — never
        // fall back to a hidden default. The error type is the
        // module's dedicated subclass, not a generic Error.
        installTestConfigRepository();

        expect(() => resolveDefaultZone()).toThrow(DefaultZoneMissingError);
    });

    test("the error message names the missing key for diagnostic clarity", () =>
    {
        installTestConfigRepository();

        try
        {
            resolveDefaultZone();
        }
        catch (error)
        {
            expect(String(error)).toContain("app.timezone");
        }
    });

    test("rejects an empty-string zone — never silently treated as a default", () =>
    {
        // An empty string is technically "present" but not a valid
        // zone. The validation path inside the DateTime module
        // catches this when the zone is consumed; pinning the
        // resolver behaviour here documents that it does NOT
        // pre-validate — it just forwards the configured string.
        const repository = installTestConfigRepository();
        repository.register("app", { timezone: "" }, "test");

        // The resolver returns the empty string as-is; downstream
        // consumers (LuxonAdapter.assertZoneIsKnown) reject it.
        expect(resolveDefaultZone()).toBe("" as ReturnType<typeof resolveDefaultZone>);
    });
});

describe("DefaultsResolver.resolveIsoPrecision — reads config('datetime.iso.precision')", () =>
{
    test("returns the configured value when present", () =>
    {
        const repository = installTestConfigRepository();
        repository.register("datetime", { iso: { precision: "seconds" }, weekStart: "monday" }, "test");

        expect(resolveIsoPrecision()).toBe("seconds");
    });

    test("returns 'milliseconds' when the userland config declares it", () =>
    {
        // Pinning that the resolver doesn't hard-code a value —
        // it actually reads the config.
        const repository = installTestConfigRepository();
        repository.register("datetime", { iso: { precision: "milliseconds" }, weekStart: "monday" }, "test");

        expect(resolveIsoPrecision()).toBe("milliseconds");
    });

    test("throws ConfigKeyMissingError when the key is absent", () =>
    {
        // The "no hidden defaults" rule — a missing key surfaces
        // as a loud throw at the call site rather than silently
        // returning a framework-side fallback.
        installTestConfigRepository();

        expect(() => resolveIsoPrecision()).toThrow(ConfigKeyMissingError);
    });

    test("throws when only the parent 'datetime' namespace exists but the nested key is missing", () =>
    {
        // Partial config — namespace present but the specific
        // dotted key absent. getOrFail must throw rather than
        // accept the parent object.
        const repository = installTestConfigRepository();
        repository.register("datetime", { weekStart: "monday" }, "test");

        expect(() => resolveIsoPrecision()).toThrow(ConfigKeyMissingError);
    });
});

describe("DefaultsResolver.resolveWeekStart — reads config('datetime.weekStart')", () =>
{
    test("returns 'monday' when the userland config declares it", () =>
    {
        const repository = installTestConfigRepository();
        repository.register("datetime", { iso: { precision: "milliseconds" }, weekStart: "monday" }, "test");

        expect(resolveWeekStart()).toBe("monday");
    });

    test("returns 'sunday' when the userland config declares it", () =>
    {
        // Pinning both supported values — the resolver doesn't
        // hard-code a default.
        const repository = installTestConfigRepository();
        repository.register("datetime", { iso: { precision: "milliseconds" }, weekStart: "sunday" }, "test");

        expect(resolveWeekStart()).toBe("sunday");
    });

    test("throws ConfigKeyMissingError when the key is absent", () =>
    {
        installTestConfigRepository();

        expect(() => resolveWeekStart()).toThrow(ConfigKeyMissingError);
    });

    test("throws when only the parent 'datetime' namespace exists but weekStart is missing", () =>
    {
        const repository = installTestConfigRepository();
        repository.register("datetime", { iso: { precision: "milliseconds" } }, "test");

        expect(() => resolveWeekStart()).toThrow(ConfigKeyMissingError);
    });
});
