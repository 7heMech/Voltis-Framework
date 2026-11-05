/**
 * Why graph validation could not place a root class no binding names:
 *
 * - `not-found`: the container knows no class it could be — none of
 *   the classes scanned from `modules/` and `shared/`, or, in a
 *   production build, none the build registered.
 * - `not-exported`: it was scanned, but its file does not export it,
 *   so a production build would not register it.
 */
export type UnplaceableRootClassReason = "not-found" | "not-exported";
