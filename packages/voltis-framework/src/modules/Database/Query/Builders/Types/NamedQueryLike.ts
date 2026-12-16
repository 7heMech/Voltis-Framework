import type { NamedQuery } from "#voltis/modules/Database/Query/Builders/NamedQuery";
import type { SourceFamilies } from "#voltis/modules/Database/Query/Builders/Types/QueryState";

/** Any named query, whatever it is typed over — what `with()` collects. */
export type NamedQueryLike = NamedQuery<string, object, SourceFamilies, string>;
