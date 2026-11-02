/**
 * An aggregate repository class. Only its identity matters here: it
 * keys what the unit of work tracks an entity as.
 */
export type AggregateRepositoryClass = abstract new (...constructorArguments: never[]) => object;

/**
 * What the unit of work tracks an object as: `"row"` for every row a
 * table repository or a relation load hands out, and the repository
 * class for an aggregate root, so a table's rows and its entities never
 * collide in one request.
 */
export type PersistenceMapping = "row" | AggregateRepositoryClass;
