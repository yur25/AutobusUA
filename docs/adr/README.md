# Architecture Decision Records

ADR зберігаються в цій папці у форматі MADR.

Імена файлів мають формат:

```text
ADR-NNN-коротка-назва.md
```

Для створення ADR використовується [ADR template](../../standards/adr-template.md).

## ADR index

- [ADR-001: Модульний моноліт](ADR-001-модульний-моноліт.md)
- [ADR-002: PostgreSQL замість SQLite](ADR-002-postgresql-замість-sqlite.md)
- [ADR-003: `pg` і параметризований SQL замість Prisma](ADR-003-pg-замість-prisma.md)
- [ADR-004: Native `AsyncLocalStorage` для контексту запиту](ADR-004-native-async-local-storage.md)
- [ADR-005: Vitest замість `node:test` для тестового набору](ADR-005-vitest-zamist-node-test.md)
- [ADR-006: Render як платформа для staging](ADR-006-render-для-staging.md)
- [ADR-007: Винесення Bookings у приватний workspace-пакет із транзакційним DI](ADR-007-bookings-workspace-package.md)
