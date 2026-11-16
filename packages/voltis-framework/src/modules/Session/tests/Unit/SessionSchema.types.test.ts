import { expect, test } from "bun:test";

import type { RequestSession } from "@voltis/modules/Session/RequestSession";
import { SessionSchema } from "@voltis/modules/Session/SessionSchema";

/**
 * How a schema's keys are typed: a value's key reads and writes its
 * declared type, and a former name's key can be read and removed but
 * never written. The teeth are in `bun run typecheck`: each
 * `@ts-expect-error` below fails the type check if the call it marks
 * starts to compile. The runtime test at the bottom only proves the
 * file loaded.
 */

const CartSession = SessionSchema.define("cart", {
    items: SessionSchema.value<readonly string[]>({ storedAs: "items_v2" }),
    coupon: SessionSchema.value<string>(),
    formerItems: SessionSchema.former<readonly number[]>("items"),
});

/** Never called: it exists for the type checker to read. */
function typedUses(session: RequestSession): void
{
    const items: readonly string[] | undefined = session.get(CartSession.items);
    const formerItems: readonly number[] | undefined = session.pull(CartSession.formerItems);

    session.put(CartSession.coupon, "SPRING");
    session.forget(CartSession.formerItems);
    session.has(CartSession.formerItems);
    session.keep(CartSession.coupon);

    // @ts-expect-error -- a former name can never be written.
    session.put(CartSession.formerItems, [1]);

    // @ts-expect-error -- nor flashed.
    session.flash(CartSession.formerItems, [1]);

    // @ts-expect-error -- a value is written as its declared type.
    session.put(CartSession.coupon, 42);

    // @ts-expect-error -- and read as it.
    const wrongRead: number | undefined = session.get(CartSession.coupon);

    // @ts-expect-error -- a stored key is never a string the caller writes.
    session.get("cart.coupon");

    void items;
    void formerItems;
    void wrongRead;
}

test("the typed uses compile, and the file loads", () =>
{
    expect(typeof typedUses).toBe("function");
});
