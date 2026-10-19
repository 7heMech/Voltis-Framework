/**
 * How a builder write treats the columns its table declares writes
 * manage. `timestamps`: `"default"` stamps what the statement stamps on
 * its own — every INSERT row of values, an upsert's update arm and a
 * merge's arms, and an UPDATE that sets a value, but not one whose only
 * assignments are increments and decrements; `"always"` stamps that one
 * too (`withTimestamps()`); `"never"` stamps nothing
 * (`withoutTimestamps()`).
 * `versioning`: `"bump"` moves the version on in every UPDATE and every
 * upsert or merge update arm; `"skip"` leaves it as it is
 * (`withoutVersioning()`).
 */
export type ManagedWriteMode = {
    readonly timestamps: "default" | "always" | "never";
    readonly versioning: "bump" | "skip";
};
