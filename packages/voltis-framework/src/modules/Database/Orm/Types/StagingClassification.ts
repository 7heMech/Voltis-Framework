import type { TrackedObjectEntry } from "#voltis/modules/Database/Orm/Types/TrackedObjectEntry";

/**
 * What the unit of work finds an object to be when it is staged,
 * removed or committed: new to it, or tracked by the calling scope,
 * with the entry the scope holds for it.
 */
export type StagingClassification =
    | { readonly persistence: "new" }
    | { readonly persistence: "tracked"; readonly entry: TrackedObjectEntry };
