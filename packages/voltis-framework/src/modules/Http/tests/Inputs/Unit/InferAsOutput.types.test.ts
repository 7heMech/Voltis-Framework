import { describe, expect, test } from "bun:test";

import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { InferAsOutput } from "@voltis/modules/Http/Inputs/InferAsOutput";
import type { QueryInputs } from "@voltis/modules/Http/Inputs/QueryInputs";
import type { BooleanField } from "@voltis/modules/Validation/Fields/BooleanField";
import type { NumberField } from "@voltis/modules/Validation/Fields/NumberField";
import type { StringField } from "@voltis/modules/Validation/Fields/StringField";
import type { Result } from "@voltis/modules/Utilities/Result/Result";
import type { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { v } from "@voltis/modules/Validation/Helpers/v";

// Type-level regression guard for the inferred return types of the
// typed input accessors (`query.as`, `body.as`, `paramAs`, and their
// `try*` counterparts). The inferred type IS the headline DX promise
// of this feature — `request.query.as("page", v.number().optional())`
// resolving to `number | undefined` rather than `unknown` or a
// hand-cast — so it deserves a permanent guard, not just runtime
// behaviour tests.
//
// IMPORTANT: the teeth of this file are in the TypeScript compiler,
// not the Bun runtime. `bun test` erases types, so the runtime test
// at the bottom only confirms the file loaded. The real enforcement
// is `bunx tsc --noEmit` (which type-checks test files): if any
// `Equal<...>` below resolves to `false`, `Expect<false>` violates
// its `extends true` constraint and the compile fails. Run the type
// check as part of CI to keep this guard live.

// Exact type-equality. `Expect<Equal<A, B>>` compiles only when A and
// B are identical — catching both under-widening (missing `| null`)
// and over-widening (a stray `| undefined`).
type Equal<X, Y> =
    (<T>() => T extends X ? 1 : 2) extends (<T>() => T extends Y ? 1 : 2) ? true : false;
type Expect<T extends true> = T;

// --- InferAsOutput<Field> directly: the widening matrix ---
// IsOptional adds `| undefined`; IsNullable adds `| null`; neither
// flag leaves the base output untouched.
type _InferMatrix = [
    Expect<Equal<InferAsOutput<NumberField<false, false>>, number>>,
    Expect<Equal<InferAsOutput<NumberField<true, false>>, number | undefined>>,
    Expect<Equal<InferAsOutput<NumberField<false, true>>, number | null>>,
    Expect<Equal<InferAsOutput<NumberField<true, true>>, number | null | undefined>>,
    Expect<Equal<InferAsOutput<StringField<false, false>>, string>>,
    Expect<Equal<InferAsOutput<StringField<true, false>>, string | undefined>>,
    Expect<Equal<InferAsOutput<BooleanField<false, true>>, boolean | null>>,
];

// --- Through the actual accessor methods (end-to-end inference) ---
// Never called — declared purely so `tsc` checks the awaited return
// types the methods expose. Referenced via `void` so the framework's
// noUnusedLocals does not flag it.
async function methodReturnTypes(query: QueryInputs, request: HttpRequest): Promise<void>
{
    const optionalQuery = await query.as("page", v.number().integer().optional());
    const requiredQuery = await query.as("page", v.number().integer());
    const nullableQuery = await query.as("page", v.number().integer().nullable());
    const triedQuery = await query.tryAs("page", v.number().integer());

    const requiredParam = await request.paramAs("id", v.number().integer());
    const triedParam = await request.tryParamAs("id", v.number().integer());

    const checks: [
        Expect<Equal<typeof optionalQuery, number | undefined>>,
        Expect<Equal<typeof requiredQuery, number>>,
        Expect<Equal<typeof nullableQuery, number | null>>,
        Expect<Equal<typeof triedQuery, Result<number | null, ValidationException>>>,
        Expect<Equal<typeof requiredParam, number>>,
        Expect<Equal<typeof triedParam, Result<number | null, ValidationException>>>,
    ] = [true, true, true, true, true, true];

    void checks;
}

void methodReturnTypes;

describe("InferAsOutput — typed-accessor return-type inference", () => {
    test("the widening matrix and method return types are pinned at compile time", () => {
        // This runtime assertion is a placeholder so the file is a
        // real test in the suite. The meaningful checks are the
        // compile-time `Expect<Equal<...>>` tuples above, enforced by
        // `bunx tsc --noEmit`. If you are reading this because the
        // test "passed" but you changed the inference — re-run the
        // type check; that is where a broken `Equal<...>` surfaces.
        const matrix: _InferMatrix = [true, true, true, true, true, true, true];

        expect(matrix).toHaveLength(7);
    });
});
