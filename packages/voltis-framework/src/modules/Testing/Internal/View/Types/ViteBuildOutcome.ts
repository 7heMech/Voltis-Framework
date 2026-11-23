/** How a `ScratchViteProject` build ended. */
export type ViteBuildOutcome =
    | { readonly outcome: "built" }
    | { readonly outcome: "failed"; readonly error: Error };
