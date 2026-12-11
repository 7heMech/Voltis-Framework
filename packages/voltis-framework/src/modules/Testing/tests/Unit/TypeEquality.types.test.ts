import { expect, test } from "bun:test";
import type { Equal, Expect } from "#voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * The type-equality pair every `*.types.test.ts` pins its types with:
 * `Equal` is true only for identical types, and `Expect` compiles only
 * for `true`. A loose `Equal` — mutual assignability, say — would let
 * a type pin pass with the type it guards widened, so the cases that
 * must be false matter as much as those that must be true.
 */

type IdenticalTypes = [
    Expect<Equal<string, string>>,
    Expect<Equal<{ readonly id: number }, { readonly id: number }>>,
    Expect<Equal<"a" | "b", "b" | "a">>,
];

type DifferentTypes = [
    // @ts-expect-error — a literal is narrower than the type it belongs to
    Expect<Equal<"a", string>>,
    // @ts-expect-error — `any` and `unknown` accept each other, yet are not the same type
    Expect<Equal<any, unknown>>, // eslint-disable-line @typescript-eslint/no-explicit-any -- the pin is that Equal tells any from unknown
    // @ts-expect-error — a readonly array is not a mutable one
    Expect<Equal<readonly string[], string[]>>,
    // @ts-expect-error — an optional property is not a required one
    Expect<Equal<{ id?: number }, { id: number }>>,
    // @ts-expect-error — `never` is not `unknown`
    Expect<Equal<never, unknown>>,
];

test("every pin above is enforced by the type checker, not by this runtime pass", () => {
    const pinnedCases: [IdenticalTypes, DifferentTypes] | null = null;

    expect(pinnedCases).toBeNull();
});
