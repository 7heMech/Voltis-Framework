import { describe, expect, test } from "bun:test";

import { HashingConfigInvalidError } from "@voltis/modules/Hashing/Errors/HashingConfigInvalidError";
import { InvalidHashOptionError } from "@voltis/modules/Hashing/Errors/InvalidHashOptionError";
import { PasswordNormalisation } from "@voltis/modules/Hashing/Internal/PasswordNormalisation";
import type { PasswordHashOptions } from "@voltis/modules/Hashing/Types/PasswordHashOptions";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * `PasswordNormalisation` decides the text of a password that is hashed
 * or checked: rewritten into Unicode NFKC, so one password typed in two
 * Unicode forms on two devices is one password, or exactly as given.
 * Hashing and checking ask this one class, so they cannot disagree. This
 * file pins the rewriting itself, the choice the `hashing.normalisePasswords`
 * setting and a call's `normalise` option make between them, and the
 * refusal of a setting or an option that is not true or false, whose
 * error names the kind of value and never the value.
 */

/** `é` as one code point, as one keyboard sends it. */
const COMPOSED_E_ACUTE = "é";

/** `é` as `e` followed by a combining accent, as another keyboard sends it. */
const DECOMPOSED_E_ACUTE = "é";

/** A full-width `A`, which a keyboard set to a wide layout sends. */
const FULL_WIDTH_A = "Ａ";

/** The ways a value outside true or false can be written, by the kind of value each is. */
const VALUES_THAT_ARE_NOT_TRUE_OR_FALSE: readonly (readonly [string, unknown, string])[] = [
    ["text that reads as false", "false", "text"],
    ["text that reads as yes", "yes-please", "text"],
    ["a number", 7, "a number"],
    ["zero", 0, "a number"],
    ["null", null, "null"],
    ["an array", [true], "an array"],
    ["an object", { enabled: true }, "an object"],
];

describe("PasswordNormalisation.normalise()", () =>
{
    test.each([
        ["a decomposed é", `caf${DECOMPOSED_E_ACUTE}`, `caf${COMPOSED_E_ACUTE}`],
        ["a composed é, which is already the form", `caf${COMPOSED_E_ACUTE}`, `caf${COMPOSED_E_ACUTE}`],
        ["a full-width letter", `${FULL_WIDTH_A}dmin`, "Admin"],
        ["a ligature, a compatibility form", "ﬁsh", "fish"],
        ["a Roman numeral, a compatibility form", "Ⅻ", "XII"],
    ])("rewrites %s into the one form every normalised password is hashed in", (_label, typed, normalised) =>
    {
        expect(PasswordNormalisation.normalise(typed)).toBe(normalised);
    });

    test.each([
        ["plain ASCII", "correct horse battery staple"],
        ["a space at each end", "  padded secret  "],
        ["letters in both cases", "MiXeD-CaSe-Secret"],
        ["an empty string", ""],
        ["an emoji, two UTF-16 code units", "secret \u{1F642}"],
        ["a lone surrogate, which normalising leaves in place", "pass\uD800word"],
    ])("leaves %s exactly as it was: nothing is removed and no case is folded", (_label, typed) =>
    {
        expect(PasswordNormalisation.normalise(typed)).toBe(typed);
    });
});

describe("PasswordNormalisation — the setting and the option", () =>
{
    test("a setting left out takes the default, which normalises", () =>
    {
        expect(PasswordNormalisation.APPLIED_BY_DEFAULT).toBe(true);
        expect(PasswordNormalisation.fromSetting(undefined).isAppliedTo(undefined)).toBe(true);
    });

    test.each([
        ["setting on, the call silent", true, undefined, true],
        ["setting on, the call says true", true, { normalise: true }, true],
        ["setting on, the call says false", true, { normalise: false }, false],
        ["setting off, the call silent", false, undefined, false],
        ["setting off, the call says true", false, { normalise: true }, true],
        ["setting off, the call says false", false, { normalise: false }, false],
        ["setting on, the call gives options without normalise", true, {}, true],
        ["setting off, the call gives options without normalise", false, {}, false],
    ])("%s: the call's own option decides when it gives one, and the setting when it does not", (_label, setting, options, isApplied) =>
    {
        expect(PasswordNormalisation.fromSetting(setting).isAppliedTo(options)).toBe(isApplied);
    });

    test.each(VALUES_THAT_ARE_NOT_TRUE_OR_FALSE)("a setting of %s is refused with HashingConfigInvalidError naming the setting and the kind of value, never the value", (_label, setting, kind) =>
    {
        const refusal = FailureCapture.thrown(() => PasswordNormalisation.fromSetting(setting), HashingConfigInvalidError);

        expect([refusal.code, refusal.key, refusal.suppliedValue, refusal.requirement]).toEqual([
            "hashing-config-invalid",
            "hashing.normalisePasswords",
            kind,
            "must be true or false",
        ]);
        expect(refusal.message).toContain(`has a value that is ${kind}, which must be true or false.`);
        expect(refusal.message).not.toContain("yes-please");
    });

    test.each(VALUES_THAT_ARE_NOT_TRUE_OR_FALSE)("a call's normalise option of %s is refused with InvalidHashOptionError naming the option and the kind, never the value", (_label, option, kind) =>
    {
        const normalisation = PasswordNormalisation.fromSetting(true);
        const refusal = FailureCapture.thrown(() => normalisation.isAppliedTo({ normalise: option as boolean }), InvalidHashOptionError);

        expect([refusal.code, refusal.optionName]).toEqual(["hashing-invalid-option", "normalise"]);
        expect(refusal.message).toBe(`The 'normalise' option of Hash.make() and Hash.verify() must be true or false when it is given, and this call passed ${kind}.`);
    });

    test("an option given as undefined, as a JavaScript caller's spread options can give it, is the same as one left out, so the setting decides", () =>
    {
        // @ts-expect-error -- an explicit undefined, which the option's type refuses and a JavaScript caller can still pass
        const optionsHoldingUndefined: PasswordHashOptions = { normalise: undefined };

        expect(PasswordNormalisation.fromSetting(false).isAppliedTo(optionsHoldingUndefined)).toBe(false);
        expect(PasswordNormalisation.fromSetting(true).isAppliedTo(optionsHoldingUndefined)).toBe(true);
    });
});
