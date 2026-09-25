// This file is the `index()` helper, one function like every file
// beside it — NOT a barrel for the directory. Nothing may import the
// `Schema/Helpers` directory path: under `moduleResolution: "bundler"`
// a directory import resolves to this file and would bind the helper
// where a barrel was expected.
import { IndexDefinition } from "@voltis/modules/Database/Schema/Constraints/IndexDefinition";
import type { IndexItem } from "@voltis/modules/Database/Schema/Constraints/IndexDefinition";

/**
 * Declares an index over the table's own columns, expressions and
 * ordered columns — `index(users.teamId)`, `index(users.createdAt.desc())`,
 * `index(users.email.lower())` — chained with `.unique()`, `.using()`,
 * `.where()`, `.include()` and `.name()`. Used inside the `indexes`
 * callback of `table()`; recorded only, nothing creates it.
 */
export function index(...items: readonly IndexItem[]): IndexDefinition
{
    return IndexDefinition.over(items);
}
