/**
 * What a module's aggregate repository contract extends — declared by
 * the Database module, whose `AggregateRepository` implements it, and
 * re-exported here for the application layer, whose contracts live in
 * a module's `Application/Contracts/`, since the Database module cannot
 * import this one.
 */
export type { AggregateRepositoryContract } from "@voltis/modules/Database/Orm/Contracts/AggregateRepositoryContract";
