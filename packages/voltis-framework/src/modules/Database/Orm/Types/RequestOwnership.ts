/**
 * How a request holds an object: not at all (`none`); as an object the
 * ORM hands out as itself — a row or an entity, which keeps its identity
 * wherever it is assigned (`object`); or as a value read off one — a
 * jsonb document, an array — which is copied like any plain value
 * (`value`).
 */
export type RequestOwnership = "none" | "object" | "value";
