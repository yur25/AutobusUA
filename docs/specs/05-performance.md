# Spec 05

## Профілювання та винесення модуля в бібліотеку

## Context

### Current State

AutobusUA — NestJS модульний моноліт (`Auth`, `Carriers`, `Trips`, `Bookings`)
із PostgreSQL/`pg`, SQL у repositories, Docker Compose та Makefile. Є
`GET /version` із SHA та реалізовані `make load`/`make profile` з pinned k6,
synthetic seed, локальною disposable PostgreSQL, контролем цілей і збором
результатів.

Початковий baseline охопив browse, protected, write й auth, окремі CPU/heap
профілі та SQL `EXPLAIN ANALYZE` з row counts і перевіркою індексів. Початковий
suite зберігає статус `failed` через помилку fixture у contention; окремі
успішні shared-trip і last-seat прогони та Auth/Bookings investigation
збережені окремо. Baseline придатний для початкових гіпотез і вибору модуля,
але має малі вибірки деяких профілів і обмеження fingerprints; він не є сам
по собі валідною відтворюваною парою для до/після.

За результатами окремого дослідження обрано Bookings: у конкурентному
shared-trip сценарії purchase p95 становив 25,84–32,63 мс проти
15,00–20,17 мс на різних рейсах; `lock_trip` p95 — 15,92–19,43 мс проти
1,12–1,49 мс. Це доказ чутливості до контрольованої конкуренції, а не
підтвердження production bottleneck. ADR-007 прийнято, pre-extraction
контрольний набір зафіксовано, а Bookings винесено в приватний workspace-пакет
із application-side PostgreSQL та idempotency адаптерами.
Два post-extraction suites використали той самий seed anchor і профілі:
повторюваного Bookings-specific bottleneck не виявлено, але й вимірюваного
приросту немає; невеликий browse p95 зсув і шум першого post suite описані у
[звіті порівняння](../05-performance-post-extraction.md) та
[аудиті](../audits/05-performance-audit.md).

Деталі, цифри та обмеження наведені у [baseline звіті](../05-performance-baseline.md),
[дослідженні Auth і Bookings](../05-performance-investigation.md) та
[pre-extraction звіті](../05-performance-pre-extraction.md) і
[матриці профілювання](../05-performance-profile.md).

### Problem

Без вимірювань неможливо обґрунтувати bottleneck і вибір модуля для винесення;
без контракту та DI зберігається зв'язок із конкретними ресурсами.

## Goal

Зібрати локальну baseline, за вимірами обрати модуль і винести його в приватний
workspace-пакет із типізованим контрактом та DI. Порівняти до/після однаковим
профілем; абсолютний SLA не встановлюється.

## Scope

### In scope

- k6 у Docker із pinned версією; команди `make load` і `make profile`,
  повтори, percentiles, CPU/RAM і час очікування.
- Синтетичний seed, `EXPLAIN ANALYZE`, row counts та перевірка індексів.
- Вимірювальний вибір і винесення модуля, контракт, DI, ADR та аудит.
- Оновлення README, Makefile help і verification checklist.

### Out of scope

- Трафік/SQL/дані на staging чи production; лише локальна disposable PostgreSQL.
- Production SLA/capacity, frontend, Lighthouse, PageSpeed і web-vitals
  (frontend у репозиторії відсутній).
- npm-публікація, окремий repository, непідтверджені SQL-оптимізації та
  непов'язані зміни бізнес-поведінки.

## Implementation

### Виконано

- Підготовлено локальну performance-інфраструктуру, відтворювані сценарії
  навантаження й профілювання, синтетичний seed, перевірки безпечної цілі,
  окремі результати та SQL-дослідження.
- `make load-pre-extraction` виконує короткі триразові повтори основних
  профілів на large seed, включно з окремим читанням квитків; зберігає raw k6
  samples, Docker stats, SQL/pool metrics та метадані точного Git стану.
- Проведено baseline та додаткові контрольовані перевірки Auth і Bookings;
  первинний вибір після вимірювань — Bookings, Auth розглянуто й відхилено
  як кандидата.
- Рішення про межу бібліотеки та DI описано в
  [ADR-007](../adr/ADR-007-bookings-workspace-package.md), статус Accepted.
- Зафіксовано короткий pre-extraction baseline з окремим `tickets-read`
  профілем у [звіті pre-extraction](../05-performance-pre-extraction.md).
- Реалізовано приватний пакет `@autobusua/bookings` у
  `packages/bookings`: use cases, типізовані порти, DI clock/ID/logger/UoW,
  application-side Nest error mapping та PostgreSQL unit-of-work адаптер.
  Пакет не імпортує NestJS, PostgreSQL чи `SqlExecutor`; спільний idempotency
  store і таблиця лишаються без змін.
- Count і сторінка tickets лишилися під одним `REPEATABLE READ READ ONLY`
  snapshot; інтеграційний тест навмисно вносить запис між count/page та
  перевіряє консистентність результату.
- Workspace build підключено до application build, typecheck, tests, dev
  startup і Docker runtime image.
- Проведено два post-extraction suite на тому самому large seed anchor,
  rates, warm-up, тривалості, VU limits та infrastructure images. Результати,
  app image digest, fingerprints, SQL/pool і CPU/RAM наведено у
  [звіті порівняння](../05-performance-post-extraction.md); приросту
  продуктивності не підтверджено, а малий browse p95 зсув лишається
  невизначеним на тлі run-to-run шуму.
- Підсумок архітектурної перевірки й Top-3 виміряних ризиків зафіксовано в
  [аудиті Spec 05](../audits/05-performance-audit.md).

### Обрана межа та вимоги до реалізації

Приватний workspace-пакет Bookings має містити типізовані use cases і
бізнес-правила без залежності від NestJS, PostgreSQL, `SqlExecutor` чи інших
application-specific реалізацій. Застосунок лишається composition root і
надає реалізації DI-портів, HTTP adapters, DTO та мапінг помилок.

Реалізація міститься в `packages/bookings/src`; публічний entry point експортує
тільки use cases, типи контракту та transport-neutral `BookingError`.
`BookingsService` адаптує ці помилки до HTTP, а
`PostgresBookingsUnitOfWork` мостить типізований transaction port до
існуючих repository методів і канонічного спільного idempotency helper/store.
Бізнес-бібліотека отримує clock, ID generator, logger, read repository та
unit of work через constructor dependencies.

Порт запису має забезпечувати атомарність ідемпотентності, операцій над
квитком і рейсом в одному транзакційному контексті. Існуючий спільний
механізм idempotency лишається канонічним і application-side: Bookings має
використовувати його через адаптер/порт, не створюючи окремої таблиці,
сховища чи власної семантики. Зміни не повинні ламати або змінювати
поведінку спільних `IdempotencyStore` та `PostgresIdempotencyStore`, які
використовують Trips і Carriers; їхні provider, таблиця, key scope, replay,
payload mismatch та expiry semantics мають лишитися сумісними. Бібліотека
Bookings не стає власником чи заміною загальної ідемпотентності.

Порт читання списку квитків має обов'язково забезпечувати один узгоджений
read snapshot для `count` і сторінки результатів. Це зберігає нинішню
семантику `REPEATABLE READ READ ONLY`; окремі запити, які можуть бачити різні
стани даних, не є допустимою реалізацією цього контракту.

До початку винесення потрібно зафіксувати відтворюваний pre-extraction
baseline. Наявні результати baseline та investigation зберігаються як
історичні артефакти й не перезаписуються. Новий pre-extraction набір має
зафіксувати точний commit і чистоту worktree, fingerprint вихідних файлів,
digest інструментальних і базових образів, версії Node/k6/PostgreSQL та
залежностей, конфігурацію, seed anchor, сценарії, arrival rates, тривалість,
warm-up, кількість повторів та межі ресурсів. Digest application image
фіксується окремо для кожного стану коду; образи збираються однаковим
відтворюваним способом. Для post-extraction використовуються ті самі
seed-дані (або відтворений еквівалент із тим самим anchor), версії
інструментів/інфраструктури, базові образи, конфігурація й профілі. Якщо
pre-extraction дані неможливо відтворити або зіставити за цими умовами,
baseline слід повторити до порівняння, не перезаписуючи попередні результати.
Короткий профіль `make load-pre-extraction` виконує кожен endpoint протягом
60 секунд × 3 повтори з 30-секундним warm-up перед кожним повтором. Окремий
`tickets-read` профіль виконує 2 запити/с — це 10% від browse 20 запитів/с —
і варіює page size відповідно до захищених read-профілів. Це коротка
контрольна вибірка, не заміна повної baseline матриці або SLA.

### План профілювання

Модельний browse mix: 70% пошуку рейсів, 20% деталей, 10% квитків; окремо
захищене читання, write flow і login/Argon2. Стартові параметри, seed,
розподіл, безпечний reset, метрики та SQL-запити наведено в
[матриці профілювання](../05-performance-profile.md). Це не production
telemetry чи SLA.

Профілі генерують контрольований arrival rate, а не необмежені запити через
`constant-vus`. `make load-calibrate` виконує коротку матрицю на трьох
обсягах seed та збережених rates; результати калібрування використовуються
для погодження параметрів, але не замінюють повторний baseline.

Використовуються окремі локальні Compose project, volume та `autobusua_perf`.
Команди до SQL перевіряють allowlist host/БД і відхиляють `autobusua_test`,
невідомі адреси й зовнішні середовища; reset обмежений performance project.

Модуль ранжується за виміряним latency/CPU/DB wait і можливістю ізолювати
відповідальність; невизначеність bottleneck позначається. Приватний пакет
експортує TypeScript contracts/ports; ресурси передаються через DI. Конкретні
адаптери й Nest composition належать застосунку. ADR фіксує межу, напрямок
залежностей, альтернативи й перевірку.

## Acceptance Criteria

- **AC-1:** `make load` і `make profile` запускають pinned k6-профілі лише на локальній disposable БД та записують параметри, версії й SHA.
- **AC-2:** Прогони мають warm-up, три повтори, sample count, p50/p95/p99, throughput, помилки й розкид; SLA не вигадується.
- **AC-3:** CPU/RAM збираються окремо для app, PostgreSQL і k6; Node profiles відокремлені від latency baseline; pool і DB wait звітуються окремо.
- **AC-4:** Команди до SQL відхиляють `autobusua_test`, невідомі hosts та зовнішні БД; seed відтворюється, cleanup обмежений performance project.
- **AC-5:** SQL-звіт містить plans, row counts, параметри, індексні висновки; write `EXPLAIN ANALYZE` завершується rollback.
- **AC-6:** Модуль вибраний після baseline за цифрами; невизначений bottleneck не подається як підтверджений.

Навантаження запускається поетапно: типовий `make load` починає з 1/100
обсягів seed і короткого 1 VU pilot; повна матриця доступна через
`make load-full` після перевірки ресурсів pilot. Pilot не замінює baseline та
не використовується для вибору модуля; AC-2 застосовується до повної матриці.
- **AC-7:** Приватний пакет має typed public contract, отримує ресурси через DI
  ports і не імпортує application-specific implementations; застосунок
  споживає лише public API. Список квитків забезпечує count і page з одного
  узгодженого `REPEATABLE READ READ ONLY` snapshot. Bookings використовує
  канонічний спільний idempotency store без окремої таблиці/семантики та без
  зміни поведінки Trips і Carriers.
- **AC-8:** До/після порівнюються за відтворюваного baseline на тих самих
  даних, версіях інструментів та інфраструктури, базових образах, конфігурації
  й профілях; application image digest фіксується окремо для кожного стану.
  Фіксуються source fingerprints, seed anchor і параметри прогонів. Fake та
  PostgreSQL-адаптер застосунку проходять контрактні тести. Результат,
  повтори, розкид та обмеження об'єктивно вимірюються й документуються;
  приріст продуктивності не є умовою приймання, а його відсутність не
  вважається регресією.
- **AC-9:** ADR та аудит містять цифри, межу/DI й до трьох підтверджених bottleneck/ризиків без вигаданих findings.
- **AC-10:** `/version.commit` відповідає SHA збірки; README, Makefile help і checklist описують команди; frontend tooling не додається.
- **AC-11:** Якщо є можлива регресія, її перевіряють повторними порівнюваними
  прогонами відносно run-to-run розкиду; досліджують correctness, CPU/RAM,
  SQL/lock/pool waits. Пов'язану з винесенням причину усувають без порушення
  інваріантів і повторно вимірюють. Якщо регресія лишається або безпечне
  виправлення неможливе, її документують і подають на явне рішення до
  приймання; результат не маскують як успіх і не змінюють baseline-профіль
  для поліпшення цифр.

## Verification

Перевірити `make load` і `make profile` на дозволених/заборонених цілях, seed,
write cleanup та бізнес-інваріанти. Перед винесенням зберегти незмінний
pre-extraction baseline і метадані, потрібні для його точного відтворення;
порівняння виконувати лише після перевірки співставності source fingerprints,
версій інструментів/інфраструктури, базових образів, seed, конфігурації й
профілів. Application image digest записувати окремо для кожного стану.
Якщо умови не зіставні — повторити pre-extraction вимірювання окремим
запуском.

Перевірити контрактний тест узгодженого read snapshot для count і сторінки;
сумісність спільного idempotency provider/store, таблиці та семантики для
Bookings, Trips і Carriers; транзакційний rollback, replay та payload mismatch.
При регресії виконати кроки AC-11 і зафіксувати рішення щодо її прийнятності.
Зберегти k6/ресурсні результати, plans і row counts. Виконати build,
typecheck, релевантні unit/integration/E2E, перевірити `/version`, ADR, аудит,
`git diff --check` і відповідні пункти
[Definition of Done](../../standards/definition-of-done.md) та
[verification checklist](../../standards/verification-checklist.md).

## Open Questions

Немає блокуючих питань. Параметри матриці — стартові та можуть бути зменшені
відповідно до локальних ресурсів; абсолютний SLA не визначається.
