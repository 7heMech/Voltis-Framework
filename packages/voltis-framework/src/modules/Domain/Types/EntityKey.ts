/**
 * An entity's own id: a string (a UUID, a natural key) or a number (a
 * database-generated serial or identity). Composite keys stay a
 * persistence concern; an entity is identified by one value.
 */
export type EntityKey = string | number;
