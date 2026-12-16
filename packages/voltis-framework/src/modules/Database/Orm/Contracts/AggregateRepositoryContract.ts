import type { FindOrFailOptions } from "#voltis/modules/Database/Orm/Types/FindOrFailOptions";
import type { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import type { EntityKey } from "#voltis/modules/Domain/Types/EntityKey";

/**
 * What application code may ask of an aggregate repository: its roots
 * by key, and the staging verbs the next commit writes. A module's
 * repository contract, in its `Application/Contracts/`, extends it and
 * declares only its own finders, so a handler depends on the contract
 * rather than on the repository class, and a test can hand the handler
 * an in-memory stand-in that knows nothing of the database.
 *
 *     export interface OrderRepositoryInterface extends AggregateRepositoryContract<Order>
 *     {
 *         findOpenForCustomer(customerId: number): Promise<readonly Order[]>;
 *     }
 *
 * Declared here, beside the class that implements it, and exported
 * from `voltis/application` alone, since the contracts that extend it
 * belong to the application layer.
 *
 * Every `AggregateRepository` implements it, keyed by its table's
 * primary key. The key type defaults to the root's id type, which is
 * that key when the table's key is one column; a composite key names
 * its key object as the second argument.
 *
 * Left out on purpose, so a contract exposes only what its handlers
 * need: `all()` and `query()`, since a screen reads through a read
 * model rather than through aggregates; `hardDelete()`; and the verbs a
 * table's options add (`restore()`, `versionOf()`, `expectVersion()`).
 * A contract that needs one declares it, in the repository's own
 * signature, and only when the table has the option: those verbs are a
 * compile error on a table without it, but that check does not reach
 * through a contract, so a call there is refused at runtime instead.
 */
export interface AggregateRepositoryContract<
    RootType extends AggregateRoot<EntityKey>,
    KeyType = ReturnType<RootType["getId"]>
>
{
    /** The root for this key, or `null` when no row has it. */
    find(key: KeyType): Promise<RootType | null>;

    /**
     * The root for this key, or the error for none: the call's own
     * `notFound` first, then the repository's.
     */
    findOrFail(key: KeyType, options?: FindOrFailOptions): Promise<RootType>;

    /**
     * The roots for these keys, in one query, ordered by key. Keys no
     * row has are skipped.
     */
    findMany(keys: readonly KeyType[]): Promise<readonly RootType[]>;

    /**
     * Stages a root for the next commit, with its parts: an INSERT when
     * it is new, an UPDATE of its changes when this request loaded it.
     */
    stage(root: RootType): void;

    /**
     * Stages a root's removal: its retirement, its parts left as they
     * are, on a table with the `softDeletes` option, or its DELETE, its
     * parts first, on any other.
     */
    remove(root: RootType): void;

    /** Takes a root out of the next commit; it stays loaded. */
    unstage(root: RootType): void;
}
