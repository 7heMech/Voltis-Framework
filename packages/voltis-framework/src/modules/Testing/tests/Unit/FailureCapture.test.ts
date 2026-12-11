import { describe, expect, test } from "bun:test";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * The helper a refusal test captures its failure with. Handed the class
 * the failure must be, it either returns that failure, typed, or fails
 * naming what arrived instead — which is what keeps a test from passing
 * because an earlier, different check happened to fail too.
 */

class ExpectedRefusal extends Error
{
    public static readonly displayName: string = "ExpectedRefusal";

    public constructor(message: string)
    {
        super(message);
        this.name = "ExpectedRefusal";
    }
}

class OtherFailure extends Error
{
    public static readonly displayName: string = "OtherFailure";

    public constructor(message: string)
    {
        super(message);
        this.name = "OtherFailure";
    }
}

/** An abstract family base, as error families declare theirs. */
abstract class FailureFamily extends Error
{
    public static readonly displayName: string = "FailureFamily";
}

class FamilyMember extends FailureFamily
{
    public static override readonly displayName: string = "FamilyMember";
}

/** The assertion error a capture raises when its expectation is not met. */
async function captureOwnFailure(work: () => unknown): Promise<Error>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        if (thrown instanceof Error)
        {
            return thrown;
        }
    }

    throw new Error("the capture under test should have failed, but it did not");
}

describe("FailureCapture.rejection", () => {
    test("hands back what the call rejected with, a non-Error value included", async () => {
        const refusal = new ExpectedRefusal("refused");

        expect(await FailureCapture.rejection(() => Promise.reject(refusal))).toBe(refusal);
        expect(await FailureCapture.rejection(() => Promise.reject("a bare string"))).toBe("a bare string");
    });

    test("a call that throws before it returns a promise counts as rejecting", async () => {
        const refusal = new ExpectedRefusal("thrown at the call");

        expect(await FailureCapture.rejection(() =>
        {
            throw refusal;
        })).toBe(refusal);
    });

    test("fails when the call resolves", async () => {
        const failure = await captureOwnFailure(() => FailureCapture.rejection(() => Promise.resolve("fine")));

        expect(failure.message).toBe("expected the call to reject, but it resolved");
    });

    test("given a class, hands back the failure typed as it — an abstract family base included", async () => {
        const refusal = await FailureCapture.rejection(() => Promise.reject(new ExpectedRefusal("refused")), ExpectedRefusal);
        const member = await FailureCapture.rejection(() => Promise.reject(new FamilyMember("in the family")), FailureFamily);

        expect(refusal.message).toBe("refused");
        expect(member).toBeInstanceOf(FamilyMember);
    });

    test("given a class, fails naming the class it expected and the failure that arrived, keeping it as the cause", async () => {
        const otherFailure = new OtherFailure("an earlier check failed");
        const failure = await captureOwnFailure(() => FailureCapture.rejection(() => Promise.reject(otherFailure), ExpectedRefusal));

        expect(failure.message).toBe("expected the call to reject with ExpectedRefusal, but it rejected with OtherFailure: an earlier check failed");
        expect(failure.cause).toBe(otherFailure);
    });

    test("given a class, a rejection that is not an Error at all is named as it is", async () => {
        const failure = await captureOwnFailure(() => FailureCapture.rejection(() => Promise.reject({ code: 7 }), ExpectedRefusal));

        expect(failure.message).toContain("but it rejected with {");
        expect(failure.message).toContain("code: 7");
    });
});

describe("FailureCapture.thrown", () => {
    test("hands back what the call threw", () => {
        const refusal = new ExpectedRefusal("refused");

        expect(FailureCapture.thrown(() =>
        {
            throw refusal;
        })).toBe(refusal);
    });

    test("fails when the call returns", async () => {
        const failure = await captureOwnFailure(() => FailureCapture.thrown(() => "fine"));

        expect(failure.message).toBe("expected the call to throw, but it returned");
    });

    test("given a class, hands back the failure typed as it, and fails naming what arrived otherwise", async () => {
        const refusal = FailureCapture.thrown(() =>
        {
            throw new ExpectedRefusal("refused");
        }, ExpectedRefusal);
        const failure = await captureOwnFailure(() => FailureCapture.thrown(() =>
        {
            throw new OtherFailure("not this one");
        }, ExpectedRefusal));

        expect(refusal.message).toBe("refused");
        expect(failure.message).toBe("expected the call to throw with ExpectedRefusal, but it threw with OtherFailure: not this one");
    });
});
