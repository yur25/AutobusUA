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
- Dockerfile, startup migrations, ручні index operations, принцип окремого
  виконання майбутніх backfills, окремий seed, backward-compatible rollout і
  аудит CI.

### Out of scope

- Production deployment/promotion; майбутній production використовує ті самі
  Dockerfile, entrypoint і structural migration mechanism, але власні
  config/secrets.
- `make mutation` для кожного PR; однаковий image digest/Build Reuse.
- CI-доступ до staging/production secrets чи БД, SSH до production-машини,
  зміни бізнес-логіки поза deployment.

## Implementation

Реалізовано CI, захист `main`, окрему операцію індексів і публічний staging
на Render Free. Зміни Blueprint синхронізуються вручну після успішного CI,
тоді як auto-deploy Web Service налаштований на `After CI Checks Pass`.
Перший deployment і повторний deployment перевірено вручну; автоматичний
deployment після merge PR #6 і успішного CI також підтверджено. Відмову
нового rollout ще не перевірено наскрізь.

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
- **AC-9:** Конкретні backfill-операції в цій лабораторній не реалізуються,
  оскільки потреби в них немає. Майбутні backfills уповноважений адміністратор
  запускає вручну, окремо від startup, structural migrations і deployment.
- **AC-10:** Standalone-індекси створюються окремою ручною операцією, не
  startup-міграціями. Сім індексів із
  `database/index-operations/manifest.json` включають два часткові UNIQUE,
  потрібні для цілісності; первинні ключі та звичайні UNIQUE constraints
  лишаються у structural migration, а невикористаний
  `user_session_expiry_idx` видаляється. Індекси staging/production створює
  уповноважений адміністратор вручну з робочої станції проти явної цільової
  БД, без GitHub Actions, Render shell чи One-Off Jobs. CI може запускати
  runner виключно проти тимчасової БД `autobusua_test`. Кожне створення
  виконується окремою командою `CREATE INDEX CONCURRENTLY` поза транзакцією,
  де це застосовно. Runner серіалізує повтори, перевіряє наявність,
  `indisvalid`, `indisready`, очікувану унікальність і визначення індексу;
  при помилці не видаляє
  індекс автоматично, а повідомляє про перевірку й безпечне відновлення.
  Readiness перевіряє весь manifest і блокує трафік до готовності необхідних
  індексів.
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
  disk. На свіжій ізольованій PostgreSQL перевірити structural migrations,
  окреме застосування семи індексів, відмову readiness за відсутнього або
  невалідного індексу чи неправильної структури з правильною назвою, помилку
  concurrent UNIQUE побудови та ручне відновлення.
  Переконатися, що CI запускає runner виключно проти тимчасової
  `autobusua_test`, а індекси staging/production створює адміністратор із
  робочої станції; production/staging credentials недоступні workflow.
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
