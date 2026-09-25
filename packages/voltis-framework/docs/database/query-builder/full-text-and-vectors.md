# Full-text search and vectors

The full-text and vector families carry operators that belong to them alone: `tsvector()` — PostgreSQL's full-text document type, searched with `matches()` and ranked with the `ts_rank` functions — and pgvector's `vector(n)`, compared by distance. Both are ordinary columns in a `table()` declaration, read back through the same rows as every other column, and every value you compare against travels as a bound parameter. Both also lean on the server: full-text on a text search configuration, vectors on the `vector` extension — and the builder emits no DDL, so the extension, the columns and any index are yours to create — an index can be declared on the table ([Constraints and indexes](../schema/constraints-and-indexes.md)), which records it without creating it.

The examples on this page use one small table declared here in full:

```typescript
// modules/Library/Infrastructure/Persistence/Schema/ArticlesTable.ts
import { idPrimaryKey, table, text, tsvector, vector } from 'voltis/database';

export const articles = table('articles', {
    id: idPrimaryKey(),
    title: text(),
    body: text(),
    search: tsvector().configuration('english').nullable(),
    embedding: vector(3),
});
```

`search` holds the document the server built from the article's text; `embedding` holds a three-dimensional vector — real embeddings are far wider, but the shape is the same.

---

## Full-text search

### Declaring the configuration

`tsvector()` declares the column; `.configuration('english')` pins the **text search configuration** every search string over it parses under. Without one, `matches(text)` parses under the session's `default_text_search_config`, which differs between servers — a column indexed under `'english'` stems *running* to *run*, and a search parsed under some other configuration stems differently and quietly finds nothing. Declare the configuration once and every `matches()` over the column agrees with the index. An empty or NUL-bearing name is refused at declaration with `SchemaDefinitionError` — see [Column types](../schema/columns.md#full-text).

The cell is typed `string` — the server's own text form, meant to be searched, not read.

### `matches(query)`

Given a string, `matches()` parses it with `websearch_to_tsquery` under the column's declared configuration. The web-search parser never raises a syntax error on user input, which is what makes it the right default for a search box.

```typescript
// Illustrative — assumes the articles table declared above
import { db } from 'voltis/database';

const hits = await db().from(articles)
    .select(articles.id, articles.title)
    .where(articles.search.matches('running shoes'))
    .get();
```

```
select "articles"."id" as "c0", "articles"."title" as "c1" from "articles"
where "articles"."search" @@ websearch_to_tsquery($1::regconfig, $2)
-- parameters: 'english', 'running shoes'
```

Over a column that declares no configuration the same call compiles to `websearch_to_tsquery($1)` — the server's default decides.

### The query parsers

To choose the parser yourself, hand `matches()` a parsed query instead of a string. Each helper takes the configuration first — `null` leaves it to the server's default — and the search text second, bound as a parameter:

| Helper | Server function | Behaviour |
|---|---|---|
| `webSearchTsQuery(configuration, text)` | `websearch_to_tsquery` | The default parser — what `matches(string)` uses; never a syntax error on user input. |
| `plainTsQuery(configuration, text)` | `plainto_tsquery` | Every word must match. |
| `phraseTsQuery(configuration, text)` | `phraseto_tsquery` | The words must appear in order. |
| `tsQuery(configuration, text)` | `to_tsquery` | The strict parser — an explicit opt-in that raises a syntax error on malformed input, for a query the application composed itself. |

```typescript
// Illustrative — assumes the articles table declared above
import { db, phraseTsQuery, tsQuery } from 'voltis/database';

const exactPhrase = await db().from(articles)
    .where(articles.search.matches(phraseTsQuery('english', 'trail running')))
    .get();

const composed = await db().from(articles)
    .where(articles.search.matches(tsQuery('english', 'run & (shoe | boot)')))
    .get();
```

A parsed query carries its own configuration and parser into the statement — the column's declaration does not decide. Malformed text under `tsQuery()` fails at execution with `QueryExecutionError` (`sqlState` `42601`), and a configuration the server does not know fails the same way (`sqlState` `42704`) — both are the server's refusals. An empty or NUL-bearing configuration name never reaches it: the builder refuses it at the call with `QueryBuildError` — the query parsers and `tsHeadline()`'s own configuration argument alike:

```
The query cannot be built: a text search configuration name must be non-empty
```

### `toTsVector(configuration)` on text

Any text expression becomes a full-text expression with `toTsVector()`. The configuration is required here — there is no `null` form — and a `matches()` over the result parses its search string under that same configuration:

```typescript
// Illustrative — assumes the articles table declared above
import { db } from 'voltis/database';

const byTitle = await db().from(articles)
    .where(articles.title.toTsVector('english').matches('shoes'))
    .get();
// → where to_tsvector($1::regconfig, "articles"."title") @@ websearch_to_tsquery($2::regconfig, $3)
```

This is also how a declared column is filled from the builder — an `update` that sets it from the text it indexes:

```typescript
// Illustrative — assumes the articles table declared above
await db().update(articles)
    .set({ search: articles.body.toTsVector('english') })
    .where(articles.id.eq(42))
    .execute();
// → update "articles" set "search" = to_tsvector($1::regconfig, "articles"."body") where "articles"."id" = $2
```

A column the database maintains itself — a generated column or a trigger — is declared the same way and simply never written. An empty or NUL-bearing configuration is refused at the call:

```
The query cannot be built: toTsVector() needs a non-empty text search configuration name
```

### Ranking and highlighting

The ranking helpers turn a match into a score or a snippet. Each accepts the query as a string — parsed with the web-search parser — or as a parsed query from the helpers above, and each lands in the row under its own key:

| Helper | Server function | Result |
|---|---|---|
| `tsRank(vector, query)` | `ts_rank` | A number under the key `tsRank`. |
| `tsRankCd(vector, query)` | `ts_rank_cd` | A number under the key `tsRankCd`. |
| `tsHeadline(document, query, configuration?)` | `ts_headline` | The document text with its matches highlighted — `string \| null` — under the key `tsHeadline`. |

`tsHeadline()` takes the **document** — a text expression such as `articles.body`, never the vector — and an optional configuration that leads the call as a `regconfig` bind; omitted, the server's default applies to both the headline and a string query.

The rank helpers take a full-text *expression* first — a declared `tsvector` column, or what `toTsVector()` returns — and a string query parses under the configuration that expression carries: `tsRank(articles.search, 'running shoes')` parses under `'english'` because `articles.search` was declared with it, `tsRank(articles.body.toTsVector('english'), …)` likewise, and a column declared as a bare `tsvector()` leaves the string to the session's default, exactly as `matches()` does. A parsed query from the helpers above is taken as it is. `cast(expression, tsvector().configuration('english'))` carries its configuration the same way, so a cast expression ranks like a declared column:

```typescript
// Illustrative — assumes the articles table declared above
import { db, tsHeadline, tsRankCd, webSearchTsQuery } from 'voltis/database';

const query = webSearchTsQuery('english', 'running shoes');

const ranked = await db().from(articles)
    .select(
        articles.id,
        articles.title,
        tsRankCd(articles.search, query).as('rank'),
        tsHeadline(articles.body, query, 'english').as('snippet'),
    )
    .where(articles.search.matches(query))
    .orderBy(tsRankCd(articles.search, query).desc())
    .limit(20)
    .get();
```

```
select "articles"."id" as "c0", "articles"."title" as "c1",
       ts_rank_cd("articles"."search", websearch_to_tsquery($1::regconfig, $2)) as "c2",
       ts_headline($3::regconfig, "articles"."body", websearch_to_tsquery($4::regconfig, $5)) as "c3"
from "articles"
where "articles"."search" @@ websearch_to_tsquery($6::regconfig, $7)
order by ts_rank_cd("articles"."search", websearch_to_tsquery($8::regconfig, $9)) desc
limit $10
```

---

## Vectors

### Declaring

`vector(n)` declares a pgvector column of `n` dimensions; the count must be a positive integer or the declaration is refused with `SchemaDefinitionError` — see [Column types](../schema/columns.md#vectors). The `vector` extension must already exist in the database: the extension type's OID is assigned per database, which is why every vector cell is exchanged in pgvector's text form rather than pinned by type. No DDL is emitted for the extension, the column or an index — the builder trusts the declaration and never checks it against the catalogue.

### Values on the wire and back

A vector you compare or store binds as pgvector's text form under a `::vector` cast — `[0.1,0.2,0.3]` — because a JavaScript array would otherwise arrive as a PostgreSQL array literal, which the extension rejects. Before the bind is built, the value is checked: it must be an array, every component must be a finite number, and the count must match the column's declaration. These are the checks the server would make anyway, moved in front of the wire:

```
The query cannot be built: a vector comparand must hold finite numbers only

The query cannot be built: a vector comparand must have 3 dimensions to match the column — received 2
```

Reading back, a cell arrives as the server's text form and is parsed to `readonly number[]`; a SQL `NULL` reads as `null` under a `nullable()` declaration. A cell that is not a well-formed vector text — not `[…]`, an empty or non-finite component, or a cell of another type whose value is neither text of that form nor an array of finite numbers — fails the read loud with `UnrepresentableNumericValueError` rather than bending the value, and so does a cell of another width than the declaration's: a `vector(3)` column whose stored value has four components is a declaration that disagrees with the table, and the read fails naming the declared width (`declaredDecode` is `vector(3)`; `vector` for a derived expression with no declared count). See [Errors](../errors.md#unrepresentablenumericvalueerror).

```typescript
// Illustrative — assumes the articles table declared above
import { db } from 'voltis/database';

await db().insert(articles)
    .values({ title: 'Trail shoes', body: 'A field test of five pairs.', embedding: [0.12, 0.98, 0.33] })
    .execute();
// → insert into "articles" ("title", "body", "embedding") values ($1, $2, $3::vector)

const stored = await db().from(articles).where(articles.id.eq(1)).firstOrFail();
const embedding: readonly number[] = stored.embedding;
```

### Distances

Every distance is a numeric expression — usable in `where()`, `orderBy()` and `select()` like any number — and every one reads **smaller is closer**, the inner product included, because it is the raw negative inner product:

| Member | Operator | Metric |
|---|---|---|
| `l2Distance(other)` | `<->` | Euclidean distance. |
| `cosineDistance(other)` | `<=>` | Cosine distance. |
| `innerProductDistance(other)` | `<#>` | Negative inner product. |
| `l1Distance(other)` | `<+>` | Taxicab distance. |

`other` is an array of numbers — checked as above — or another vector expression, so a column can be measured against a column across a join.

```typescript
// Illustrative — assumes the articles table declared above
const probe = [0.1, 0.9, 0.4];

const close = await db().from(articles)
    .select(articles.id, articles.title, articles.embedding.cosineDistance(probe).as('distance'))
    .where(articles.embedding.cosineDistance(probe).lt(0.25))
    .get();
// → select …, "articles"."embedding" <=> $1::vector as "c2" from "articles" where ("articles"."embedding" <=> $2::vector) < $3
```

### Nearest neighbours

A nearest-neighbour query is an ordering by a distance with a limit; the server computes the metric and the rows come back closest first:

```typescript
// Illustrative — assumes the articles table declared above, and the probe vector from Distances
const nearest = await db().from(articles)
    .select(articles.id, articles.title, articles.embedding.l2Distance(probe).as('distance'))
    .orderBy(articles.embedding.l2Distance(probe).asc())
    .limit(10)
    .get();
// → select …, "articles"."embedding" <-> $1::vector as "c2" from "articles" order by "articles"."embedding" <-> $2::vector asc limit $3
```

A vector binds once per appearance — the select list and the ordering above bind it twice — so hold the query vector in a variable and pass it to both. Whether the ordering uses an index is the database's decision: an approximate-nearest-neighbour index is created outside the builder, which emits no index DDL — and is not yet declarable either, since `index()` has no `hnsw` or `ivfflat` ([Column types — still not declarable](../schema/columns.md#still-not-declarable)).

### `dimensions()`

`dimensions()` is the server's `vector_dims()` — a numeric expression answering the stored vector's dimension count:

```typescript
// Illustrative — assumes the articles table declared above
const mismatched = await db().from(articles)
    .where(articles.embedding.dimensions().ne(3))
    .count();
// → where vector_dims("articles"."embedding") <> $1
```

### What a vector cannot do

Membership is not defined for vectors: `in()` and `notIn()` are refused at the call, because the question a vector asks is "how close", not "which one":

```
The query cannot be built: in() and notIn() are not defined for vectors — order by a distance instead
```

The operators every column has otherwise apply — `eq()`, `ne()`, `isNull()`, `isNotNull()` — with a comparand bound in the same text form; see [Expressions](./expressions.md#the-operators-every-column-has).

---

## Encrypted data is not searchable

An encrypted column holds only ciphertext, which is random per write and matches nothing — so it carries none of the members on this page: no `matches()`, no `toTsVector()`, no distance. Handing one to `tsRank()`, `tsRankCd()` or `tsHeadline()` is refused at the call, naming the column. Keep a searchable column beside the encrypted one when both are needed; the full list of what an encrypted column refuses, and why, is on [Encrypted columns](./encrypted-columns.md#what-is-refused-and-why).

---

## Related

- [Column types](../schema/columns.md#full-text) — the `tsvector()` and `vector(n)` declarations beside every other family, and the declaration-time refusals.
- [Operators by family](./operators.md#text) — the text family that `toTsVector()` belongs to, and how a derived value keeps its family's operators.
- [Expressions](./expressions.md#casting) — `cast()`, the operators every column has, and output keys for a ranked or measured select list.
- [Reading](./reading.md#ordering) — `orderBy()`, `limit()` and the terminals a nearest-neighbour or ranked query ends in.
- [Aggregates and window functions](./aggregates-and-windows.md#filter-and-distinct) — `count().filter(articles.search.matches(…))` counts the matches beside other aggregates.
