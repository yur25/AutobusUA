# Spec 04

## CI/CD для AutobusUA

## Context

### Current State

`make verify` виконує format-check, ESLint, typecheck і `make test` (build,
unit, PostgreSQL integration, E2E); `make mutation` окремий. GitHub Actions і
Dockerfile відсутні; Compose запускає локальну PostgreSQL. Startup застосовує
міграції до HTTP listener; `/version` повертає build SHA.

### Problem

Немає CI, автоматичного staging deployment, тимчасової CI-БД та окремих
процесів backfill/index операцій для безперервного deployment.

## Goal

Блокувати PR із невдалими перевірками, автоматично розгортати `main` на
публічне Render staging і безпечно змінювати схему під час rollout.

## Scope

### In scope

- GitHub Actions, commit checks, захист `main` і тимчасова CI-БД.
- Публічне Render Free staging із Render PostgreSQL, авто-deploy після CI та
  SHA задеплоєного commit в `/version`.
- Dockerfile, startup migrations, ручні backfill/index operations, окремий
  seed, backward-compatible rollout і аудит CI.

### Out of scope

- Production deployment/promotion; майбутній production використовує ті самі
  Dockerfile, entrypoint і structural migration mechanism, але власні
  config/secrets.
- `make mutation` для кожного PR; однаковий image digest/Build Reuse.
- CI-доступ до staging/production secrets чи БД, SSH до production-машини,
  зміни бізнес-логіки поза deployment.

## Implementation

N/A — цей документ фіксує вимоги; реалізація буде окремим етапом після
погодження.

## Acceptance Criteria

- **AC-1:** PR у `main` запускає `verify` (`make verify`) і
  `conventional-commits`; push у `main` запускає `verify`. Mutation suite не
  входить до PR CI.
- **AC-2:** Commit check перевіряє всі нові PR commits на
  `type(optional scope): description`: `type` і `description` непорожні,
  `scope` необов'язковий; інший формат завершує check помилкою.
- **AC-3:** Branch protection вимагає PR та успішні `verify` і
  `conventional-commits`; failed або відсутній required check блокує merge.
- **AC-4:** Кожен CI run використовує й видаляє окрему PostgreSQL для
  `autobusua_test`. Actions не мають staging/production DB credentials, не
  під'єднуються до цих БД і не використовують SSH до production; token має
  лише необхідні права читання репозиторію.
- **AC-5:** Render автоматично деплоїть лише `main` після успішних CI checks.
  Staging доступний публічно, використовує Render PostgreSQL і не має
  persistent disk.
- **AC-6:** Render `GET /version` повертає повний SHA саме задеплоєного commit
  (`RENDER_GIT_COMMIT`); локальний build зберігає `GIT_COMMIT`/Git fallback.
- **AC-7:** Staging і майбутнє production використовують однакові Dockerfile,
  entrypoint та startup migrations, але окремі config/secrets. Міграції з
  image виконуються до приймання трафіку; помилка блокує readiness, а Render
  лишає попередню версію активною.
- **AC-8:** Startup migrations сумісні зі старою і новою версіями; несумісні
  зміни відкладаються за expand-and-contract. Rollback після успішного deploy
  ініціюється вручну.
- **AC-9:** Уповноважений адміністратор запускає backfills вручну, окремо від
  startup/deployment; batch фіксуються окремо, а паралельні прикладні читання
  й записи задіяних таблиць успішні.
- **AC-10:** Індекси створюються окремою ручною операцією, не startup
  міграціями. `CREATE INDEX CONCURRENTLY` застосовується де можливо поза
  транзакцією; валідність результату перевіряється, а невдале створення має
  визначене відновлення перед повтором.
- **AC-11:** Seed відокремлений від міграцій і не запускається автоматично при
  звичайному deployment.
- **AC-12:** Без persistent disk Render передає трафік новому instance після
  успішного `/health/ready`; Free web service засинає через 15 хв бездіяльності
  й може прокидатися близько хвилини, а Free PostgreSQL стає недоступною після
  30 днів із 14 днями на upgrade.
- **AC-13:** На тестовому PR по черзі внесені порушення format, lint, typecheck,
  build, тестів і Conventional Commits; кожне провалює відповідний check,
  GitHub блокує merge, PR не зливається, а Render відстежує лише `main`.

## Verification

- Перевірити PR/push checks, commit range checker, protected `main` і Render
  очікування успішного CI.
- На тимчасовому PR послідовно внести шість порушень з AC-13, зберегти логи,
  підтвердити блокування merge й відсутність staging deployment; PR не зливати.
- На staging звірити SHA `/version`, `/health/ready`, branch та відсутність
  disk. На ізольованій PostgreSQL перевірити migrations, сумісність, backfill,
  index failure handling і відсутність автоматичного seed.
- Перевірити [Definition of Done](../../standards/definition-of-done.md) та
  [verification checklist](../../standards/verification-checklist.md).

## Open Questions

Немає.

## References

- [Render deploys](https://render.com/docs/deploys)
- [Render Docker](https://render.com/docs/docker)
- [Render environment variables](https://render.com/docs/environment-variables)
- [Render PostgreSQL](https://render.com/docs/postgresql-creating-connecting)
- [Render Free](https://render.com/docs/free)
