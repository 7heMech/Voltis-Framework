/**
 * How an editor check of an app made from the template ended. `passed`
 * means "go to definition" led to the framework's source in the
 * installed package, and the editor shows no errors there. `failed`
 * carries why not, in a sentence, with what the editor reported.
 */
export type EditorDefinitionCheckResult =
    | { readonly outcome: "passed" }
    | { readonly outcome: "failed"; readonly reason: string };
