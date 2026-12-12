# Magic IndexedDB documentation

Magic IndexedDB is a typed IndexedDB library for Blazor with a LINQ-style query API. It translates supported C# predicates into browser queries, uses indexes when possible, and falls back to cursor filtering when necessary.

Magic IndexedDB 4 targets .NET 11. For .NET 10, use version 3.1.0.

Magic does not load an entire table into .NET just to apply a filter. Query planning and filtering happen in the browser, close to IndexedDB. This is especially useful for compound indexes, larger datasets, pagination, and predicates that combine `&&` and `||`.

IndexedDB is not SQL, so some query chains work differently from ordinary LINQ. The guides explain those differences where you are likely to encounter them.

Start with the four pages below. The guides and reference pages are there when you need to go deeper.

## Start here

1. [Install Magic IndexedDB](getting-started/installation.md)
2. [Define a repository and table schema](getting-started/schema.md)
3. [Build your first database workflow](getting-started/first-application.md)
4. [Learn the query syntax](guides/querying.md)

## Guides

- [Querying](guides/querying.md) — filtering, execution methods, single-record queries, and supported expression shapes
- [`Where` versus `Cursor`](guides/where-vs-cursor.md) — when Magic can attempt index optimization and when to request a cursor explicitly
- [Ordering and pagination](guides/ordering-and-pagination.md) — `OrderBy`, `Take`, `Skip`, `TakeLast`, and `StableOrdering`
- [Streaming results](guides/streaming.md) — choosing between `ToListAsync()` and `AsAsyncEnumerable()`
- [Lossless numbers](guides/lossless-numbers.md) — exact `long`, `ulong`, and `decimal` storage with native indexes and explicit compatibility policy
- [Database management](guides/database-management.md) — open, close, delete, existence, and quota operations
- [Schema evolution](guides/schema-evolution.md) — model and persisted-data change planning
- [Managed migrations](guides/migrations.md) — static assets, readiness, events, and recovery
- [Encrypted migrations](guides/encrypted-migrations.md) — authorization, protection changes, and in-place enrollment
- [Managed key rotation](guides/managed-key-rotation.md) — availability, resumability, and key retirement
- [Legacy writer cutover](guides/legacy-writer-cutover.md)
- [Migration CLI](guides/migration-cli.md) — tool installation, project export, validation, and publication
- [Migration schema declarations](guides/migration-schema.md) — default/explicit membership and shared C# model export

## Reference

- [Public API reference](reference/public-api.md)
- [Schema attributes and constructors](reference/schema-attributes.md)
- [Query expression reference](reference/query-expressions.md)
- [Adding, updating, and deleting records](reference/writes-and-transactions.md)
- [Serialization](reference/serialization.md)
- [Errors and cancellation](reference/errors-and-cancellation.md)
- [Browser storage and multiple tabs](reference/browser-support-and-storage.md)

## Architecture

- [How the query engine works](architecture/query-engine.md)
- [Universal predicate language](architecture/universal-predicate-language.md)
- [Encryption at rest design](architecture/encryption-at-rest.md)
- [Migration protocol and capabilities](architecture/migration-protocol.md)
- [Partial migration recovery](architecture/adr-partial-migration-recovery.md)
- [Authenticated migration contract](architecture/adr-authenticated-migrations.md)
- [Managed key rotation contract](architecture/adr-managed-key-rotation.md)
- [Version 3 implementation contract](architecture/v3-implementation-contract.md)

## Contributing

- [Contribution and licensing terms](../CONTRIBUTING.md)
- [Testing Magic IndexedDB](contributing/testing.md)
- [Query planner diagnostics](contributing/query-planner-diagnostics.md)
- [Bound AES-GCM invocation allowances](guides/aes-invocation-allowances.md)
- [Authenticated post-quantum key provisioning](guides/post-quantum-provisioning.md)
- [Encryption resource measurements](engineering/crypto-agility-resources.md)
- [Cryptographic agility qualification](engineering/crypto-agility-qualification.md)
- [Migration testing and release acceptance](contributing/migration-testing.md)
- [Version 3 implementation handoff](engineering/v3-handoff.md)
- [Authenticated migration acceptance handoff](engineering/protected-migrations-handoff.md)

## Upgrading and legacy versions

- [Version 3 upgrade and adoption](upgrading/v3.md)
- [Version 3 licensing and historical rights](licensing/README.md)
- [Licensing philosophy](licensing/philosophy.md)
- [Licensing frequently asked questions](licensing/faq.md)
- [Competitive scope and release records](licensing/competitive-scope.md)
- [Request written authorization](licensing/request-authorization.md)
- [.NET 10 upgrade notes](upgrading/dotnet-10.md)
- [Version 1 documentation](../MagicIndexDbWiki/Version-1.0-Legacy.md)

## A few things to know

- Version 3 uses explicit reviewed migration history. Existing databases need adoption; model drift never triggers automatic deletion. Read the [migration guide](guides/migrations.md).
- You cannot call `OrderBy` after `Where`. Use `Cursor(predicate).OrderBy(...)`, or load the filtered records and sort them in .NET.
- `ToListAsync()` returns a materialized result with the requested query ordering applied.
- `AsAsyncEnumerable()` delivers records progressively, so records from different query branches may arrive out of order. Buffer and sort them if order matters.
- Blazor applications use the C# API. The migration protocol is language-independent; direct JavaScript callers can use the documented migration engine boundary.
