import { describe, expect, test } from "bun:test";

import { InvalidUnhandledRejectionPolicyError } from "#voltis/modules/System/Config/InvalidUnhandledRejectionPolicyError";
import { UnhandledRejectionPolicyResolver } from "#voltis/modules/System/Config/UnhandledRejectionPolicyResolver";
import { UnhandledRejectionPolicy } from "#voltis/modules/System/Enums/UnhandledRejectionPolicy";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * What `app.unhandledRejections` may hold. An absent setting takes the
 * framework's default, `'log'`, and each of the two policies is taken as
 * written. Anything else fails the boot naming the setting and the two
 * values it takes, since a misspelt policy would otherwise be read as one
 * the operator never chose: a rejection that should end the process would
 * be logged and left, or the reverse.
 */

describe("UnhandledRejectionPolicyResolver", () =>
{
    test("an absent setting takes the framework's default, under which a rejection is logged and the process continues", () =>
    {
        expect(UnhandledRejectionPolicyResolver.resolve(undefined)).toBe(UnhandledRejectionPolicy.Log);
        expect(UnhandledRejectionPolicyResolver.DEFAULT_POLICY).toBe(UnhandledRejectionPolicy.Log);
    });

    test.each([UnhandledRejectionPolicy.Log, UnhandledRejectionPolicy.Exit])("'%s' is taken as written", (policy: UnhandledRejectionPolicy) =>
    {
        expect(UnhandledRejectionPolicyResolver.resolve(policy)).toBe(policy);
    });

    test.each([
        ["a misspelt policy", "exti", "'exti'"],
        ["a policy in capitals", "EXIT", "'EXIT'"],
        ["a policy with a space around it", " log", "' log'"],
        ["an empty string", "", "''"],
        ["null, which is a value and not an absent setting", null, "null"],
        ["a boolean", true, "true"],
        ["a number", 1, "1"],
        ["an object", { policy: "exit" }, "[object Object]"],
    ])("%s fails the boot, naming the setting, the two values it takes and what it was given", (_description, configuredValue: unknown, renderedValue: string) =>
    {
        const failure = FailureCapture.thrown(() => UnhandledRejectionPolicyResolver.resolve(configuredValue), InvalidUnhandledRejectionPolicyError);

        expect(failure.message).toBe(
            `'app.unhandledRejections' must be 'log' or 'exit'; received ${renderedValue}. Fix the value in config/app.ts.`
        );
        expect(failure.name).toBe("InvalidUnhandledRejectionPolicyError");
        expect(InvalidUnhandledRejectionPolicyError.displayName).toBe("InvalidUnhandledRejectionPolicyError");
    });
});
