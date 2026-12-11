import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";

/** Any error class, abstract ones included, matched by `instanceof`. */
type ErrorClass<ErrorType extends Error> = abstract new (...constructorArguments: never[]) => ErrorType;

/**
 * Captures what a call threw, or a promise rejected with, so a test
 * asserts on the failure itself. Given the class the failure must be,
 * it hands the failure back typed as that class, and fails naming what
 * arrived instead — so a refusal is pinned to the path that raised it,
 * never passed by an earlier one that happened to fail too.
 */
export class FailureCapture
{
    /** What `work` rejected with; fails when it resolves instead. */
    public static rejection(work: () => Promise<unknown>): Promise<unknown>;

    /** What `work` rejected with, which must be an `errorClass`; fails naming what arrived otherwise. */
    public static rejection<ErrorType extends Error>(
        work: () => Promise<unknown>,
        errorClass: ErrorClass<ErrorType>
    ): Promise<ErrorType>;

    public static async rejection<ErrorType extends Error>(
        work: () => Promise<unknown>,
        errorClass?: ErrorClass<ErrorType>
    ): Promise<unknown>
    {
        try
        {
            await work();
        }
        catch (rejection)
        {
            return FailureCapture.requireClass(rejection, errorClass, "reject");
        }

        throw new Error("expected the call to reject, but it resolved");
    }

    /** What `work` threw; fails when it returns instead. */
    public static thrown(work: () => unknown): unknown;

    /** What `work` threw, which must be an `errorClass`; fails naming what arrived otherwise. */
    public static thrown<ErrorType extends Error>(work: () => unknown, errorClass: ErrorClass<ErrorType>): ErrorType;

    public static thrown<ErrorType extends Error>(work: () => unknown, errorClass?: ErrorClass<ErrorType>): unknown
    {
        try
        {
            work();
        }
        catch (thrown)
        {
            return FailureCapture.requireClass(thrown, errorClass, "throw");
        }

        throw new Error("expected the call to throw, but it returned");
    }

    private static requireClass<ErrorType extends Error>(
        failure: unknown,
        errorClass: ErrorClass<ErrorType> | undefined,
        verb: "reject" | "throw"
    ): unknown
    {
        if (errorClass === undefined || failure instanceof errorClass)
        {
            return failure;
        }

        throw new Error(
            `expected the call to ${verb} with ${readConstructorName(errorClass)}, but it ${verb === "reject" ? "rejected" : "threw"} with `
            + FailureCapture.describe(failure),
            { cause: failure }
        );
    }

    private static describe(failure: unknown): string
    {
        return failure instanceof Error
            ? `${readConstructorName(failure.constructor)}: ${failure.message}`
            : Bun.inspect(failure);
    }
}
