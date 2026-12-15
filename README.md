# AutobusUA

Backend-платформа для пошуку міжміських автобусних рейсів по Україні та
купівлі квитків.

## Стек

- Node.js, TypeScript, NestJS;
- private TypeScript workspace package for Bookings use cases and contracts;
- PostgreSQL через `pg`, parameterized SQL і автоматичні міграції;
- ESLint, Prettier, TypeScript strict mode;
- Husky і lint-staged.

## Стан проєкту

HTTP API використовує PostgreSQL для автентифікації, заявок перевізників,
рейсів і квитків. Під час старту застосунок перевіряє з'єднання та застосовує
невиконані міграції; недоступна база зупиняє запуск.

Бізнес-правила купівлі та скасування квитків ізольовані в приватному пакеті
`packages/bookings`. NestJS, PostgreSQL і спільне сховище ідемпотентності
підключаються застосунком через типізовані порти; пакет не публікується в npm.

## Встановлення та запуск

Потрібні Node.js 24+, npm, GNU Make і Docker з Docker Compose.

Підготуйте локальну конфігурацію для застосунку й тестового набору
(unit, integration та E2E), використовуючи окрему тестову БД:

```powershell
Copy-Item .env.example .env
Copy-Item .env.test.example .env.test
```

Замініть усі пароль-заповнювачі у `.env` та `.env.test` на той самий локальний
пароль. Переконайтеся, що test URL вказує на окрему `autobusua_test` базу, потім
запустіть PostgreSQL і застосунок:

```bash
make install
make db-up
make dev
```

`make dev` завантажує `.env`, запускає TypeScript через SWC з налаштуваннями
декораторів із `tsconfig.json` і автоматично перезапускає застосунок після змін.
SWC не перевіряє типи, тому окремо запускайте `make typecheck` або `make verify`.

Compose ізолює PostgreSQL від системних портів, публікуючи її на `55432` за
замовчуванням. `make db-down` зупиняє та прибирає Compose-контейнери, зберігаючи
дані БД у volume; окремо запущений застосунок потрібно зупинити самостійно.
Для перегляду й схвалення заявок перевізників задайте
`BOOTSTRAP_ADMIN_PHONE` та `BOOTSTRAP_ADMIN_PASSWORD` у `.env`; обидві змінні
потрібні разом, пароль має містити щонайменше 12 символів. Без них API
запускається без адміністратора.

`make db-migrate` застосовує структурні міграції окремо; під час звичайного
запуску вони також виконуються автоматично. Операційні індекси не створюються
міграціями. Для ручного запуску проти явно підтвердженої БД задайте
`DATABASE_URL` поза історією команд і виконайте, наприклад,
`make db-indexes DB_OPERATION_TARGET=YOUR_RENDER_EXTERNAL_HOST/autobusua_staging`
(підставте host із зовнішнього Render URL). CI застосовує ці
індекси окремо лише до `autobusua_test`. Readiness не пропускає трафік, доки
всі необхідні індекси не створені, валідні й готові.

Для нової локальної БД виконайте `make db-migrate`, а потім
`make db-indexes DB_OPERATION_TARGET=localhost/autobusua` перед перевіркою
`/health/ready`; змініть ціль, якщо host або назва БД у `.env` відрізняються.

## Локальне профілювання продуктивності

Performance-тести використовують окремий Docker Compose stack із власною
PostgreSQL `autobusua_perf` на `127.0.0.1:55433`; звичайна локальна БД,
`autobusua_test`, staging та production не використовуються. Потрібен Docker
із Linux container engine. Compose project має окремий volume; звичайне
зупинення зберігає його, а `make perf-reset` видаляє тільки цей performance
volume.

`make perf-smoke` готує невеликий синтетичний набір і виконує один smoke на
k6 `0.55.0` проти health/readiness/version, пошуку рейсів та авторизованого
списку квитків. Результати зберігаються в `performance/results/`.
`make load` запускає короткий pilot; `make load-calibrate` послідовно перевіряє
arrival rate 0.5/1/2 запити за секунду, seed різного розміру та окремі read,
auth і write профілі. Профілі мають фіксований темп і обмежену кількість VU; окремий contention
тест обмежений п'ятьма flows/с і максимум п'ятьма VU.
`make load-full` запускає повторні профілі на large seed із зафіксованим
arrival rate та Docker CPU/RAM збором для app, PostgreSQL і k6. Browse виконується
при 20 запитах/с по 6 хвилин із трьома повторами; аварійні межі та решту
параметрів описано в [матриці профілювання](docs/05-performance-profile.md).
`make profile` додає Node.js CPU/heap профайлінг до browse профілю. Write та auth прогони
перед вимірюваннями повертають БД до того самого synthetic seed. Калібрування
й повні вимірювання запускайте окремо від інших тестів.
`make perf-down` зупиняє stack без видалення даних; `make perf-reset` видаляє
тільки його контейнери та volume.

Шлях до structural migrations та manifest індексів визначається від модуля
застосунку, а не від поточної директорії; під час перенесення збірки потрібно
зберегти `database/migrations` і `database/index-operations` поруч із `dist`.

Прострочені завершені записи ідемпотентності періодично видаляються;
кількість видалених записується в лог.
Планувальник увімкнений за замовчуванням; для його вимкнення можна задати
`IDEMPOTENCY_CLEANUP_SCHEDULER_ENABLED=false`. Це не вимикає обробку
простроченого ключа під час окремого запиту.

API починається з `/api/v1`; ключові маршрути наведені в
[Spec 02](docs/specs/02-implementation.md) та [ER/API diagram](docs/er-diagram.md).

Перевірка доступності застосунку:

```text
GET http://localhost:3000/health
```

Готовність застосунку до роботи з PostgreSQL:

```text
GET http://localhost:3000/health/ready
```

Версія збірки та Git commit SHA:

```text
GET http://localhost:3000/version
```

Для `make build` SHA коміту зчитується під час build і вбудовується в артефакт.
У середовищі збірки поза Git-репозиторієм можна передати повний SHA через
`GIT_COMMIT`.

Production-збірка та запуск:

```bash
make build
make start
```

Container image:

```bash
docker build --build-arg GIT_COMMIT="$(git rev-parse HEAD)" -t autobusua .
docker run --rm -e DATABASE_URL=postgresql://... -p 10000:10000 autobusua
```

Контейнер запускає `scripts/start-app.mjs`; під час NestJS startup виконується
перевірка PostgreSQL і структурні міграції з `database/migrations` до відкриття
HTTP listener. Render передає `RENDER_GIT_COMMIT` у Docker build, і цей SHA
вбудовується у `/version`.

GitHub Actions запускає `make verify` на PR і push у `main`, окремо перевіряє
нові повідомлення комітів у PR та використовує тимчасову PostgreSQL із Compose.
Налаштуйте для `main` required status checks `verify` і
`conventional-commits`; `render.yaml` задає staging service, який автоматично
деплоїться лише з `main` після успішних CI checks. Застосуйте Blueprint у
Render. Для правил ручних database operations і одноразового bootstrap
адміністратора див. [інструкції з database operations](docs/operations/04-database-operations.md).

Повний локальний pipeline перевірок:

```bash
make verify
```

`make help` показує доступні команди, зокрема `test`, `coverage`, `smoke`,
`mutation`, `typecheck`, `lint`, `format` і `format-check`. `make coverage`
перевіряє branch coverage `CarriersService`.

`make test` піднімає PostgreSQL через Docker Compose, чекає на її готовність,
застосовує structural migrations та індекси до тестової БД і послідовно
запускає unit, integration і E2E тести. Unit-тести розміщені біля класів у
`src/` і `scripts/`; integration та E2E —
відповідно в `tests/integration/` та `tests/e2e/`. Integration/E2E працюють зі
справжньою PostgreSQL. E2E запускають зібраний застосунок окремим процесом.
`CarriersService` має 100% покриття логічних гілок; його unit-тести
використовують вручну написані фейки залежностей без запуску БД чи інших
реальних модулів.

`make test` залишає PostgreSQL запущеною та не видаляє тестову БД; тести
прибирають лише створені ними записи. Для запуску потрібна виділена
`TEST_DATABASE_URL` у `.env.test`, що вказує на `autobusua_test`; міграції та
тести відмовляються працювати з іншою БД.

`make mutation` запускає Stryker із Vitest runner лише для критичної
бізнес-логіки, перевірюваної unit-тестами. Mutation score не має порога;
mutants, що вижили, класифікуються в
[звіті мутаційного аналізу](docs/audits/03-mutation-testing-report.md).
Окремий аудит структури та критеріїв приймання Spec 03 завершено; він не
входить до `make verify`; його результати наведені у
[звіті аудиту тестування](docs/audits/03-testing-audit.md).

Деталі вимог описані у [Spec 01](docs/specs/01-foundation.md),
[Spec 02](docs/specs/02-implementation.md),
[Spec 03](docs/specs/03-testing.md) і
[Spec 04 — CI/CD](docs/specs/04-cicd.md), а архітектурні рішення — у
[ADR](docs/adr/README.md).
