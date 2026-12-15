# Аудит профілювання та винесення Bookings

**Стан аудиту:** 2026-12-15
**Обсяг:** Spec 05, вибір кандидата, межа пакета, DI, збереження поведінки,
відтворюваність вимірювань і найважливіші підтверджені ризики.

Джерела: [baseline](../05-performance-baseline.md),
[дослідження Auth і Bookings](../05-performance-investigation.md),
[pre-extraction](../05-performance-pre-extraction.md),
[post-extraction comparison](../05-performance-post-extraction.md) та
[ADR-007](../adr/ADR-007-bookings-workspace-package.md).
Тести й SQL виконувалися на локальній disposable PostgreSQL; production і
staging не використовувалися.

## Результат аудиту

| Перевірка | Підтвердження | Оцінка |
| --- | --- | --- |
| Кандидат обраний за вимірюваннями | Shared-trip purchase p95 25,84–32,63 мс проти 15,00–20,17 мс на різних рейсах; `lock_trip` p95 15,92–19,43 проти 1,12–1,49 мс | Обґрунтовано для контрольованої конкуренції; це не production bottleneck |
| Пакет ізольований від application implementations | `packages/bookings` не імпортує NestJS, `pg`, `SqlExecutor` або файли застосунку; exports віддає use cases, порти, типи та `BookingError` | Відповідає |
| Ресурси передаються через DI | `BookingsUseCases` приймає typed dependencies; Nest інжектить repository і спільний idempotency store, а `BookingsService` передає їх application-owned PostgreSQL unit-of-work адаптеру, clock, UUID generator і logger | Відповідає; composition лишається в застосунку |
| Публічний контракт | Застосунок і адаптери імпортують `@autobusua/bookings` через package export; пакет має `private: true`, власний build і немає runtime dependencies | Відповідає |
| SQL і HTTP лишилися у застосунку | Nest service мапить transport-neutral errors; PostgreSQL repository і unit-of-work адаптер містяться в `src/modules/bookings` | Відповідає |
| Спільна ідемпотентність збережена | `src/common/idempotency.ts` і `PostgresIdempotencyStore` не змінювалися; Booking writes проходять через той самий helper/store та його транзакцію | Відповідає |
| Snapshot count/page | `listTickets` працює в `withReadSnapshot`; integration тест вставляє рядок між count і page та перевіряє узгоджений результат | Відповідає |
| Критичні перевірки | У попередньому implementation pass пройшли 117 unit, 31 PostgreSQL integration і 4 E2E тести, typecheck, lint, formatting та production Docker build/runtime import. У цьому аудиті повні тести й навантаження не запускалися | Відповідає; не є новим повторним прогоном |
| Перевірність до/після | Той самий large seed anchor, три повтори, rates, warm-up, VU limits і базові image IDs; обидва post suite passed | Відповідає з обмеженнями звіту |

## Топ-3 виміряні ризики

Це ранжовані зони спостереження, а не твердження про підтверджений
production bottleneck.

1. **Конкуренція покупок за один рейс (Bookings).** У трьох shared повторах
   виконано 905 purchase-запитів: 181 пакет по п'ять; перекриття було в усіх
   пакетах, максимум п'ять покупок одночасно. У контрольних separate повторах
   виконано 910 purchase-запитів: 182 пакети по п'ять, також із перекриттям
   усіх пакетів. Число 363 було сумою пакетів обох варіантів, а не кількістю
   shared purchase-запитів. `lock_trip` p95 був 15,92–19,43 мс, тоді як на
   різних рейсах — 1,12–1,49 мс. Час SQL містить повний час запиту і не є
   чистим lock wait; модель є контрольованим burst, не production частотою.
   Порядок блокувань і захист від перепродажу місць не можна прибирати заради
   latency.
2. **Wall-clock витрати login (Auth).** У дослідженні Auth `argon2.verify`
   p50 був 52,39–52,92 мс при HTTP p50 56,71–56,97 мс. Це вимір wall-clock,
   включно з очікуванням native worker, а не чистий CPU; вартість Argon2 є
   частиною захисту пароля. Дані не є підставою зменшувати параметри хешу.
3. **Селективність пошуку рейсів (Trips).** У SQL `EXPLAIN ANALYZE`
   `trips.count_search` обрав Seq Scan у всіх чотирьох перевірених фільтрах на
   таблиці з 5 000 рейсів; час був 0,543–1,289 мс. Route/date повернув 774
   рядки при оцінці 148; date-only — 4 000 при оцінці 1 335. Сторінки
   використовували `trip_departure_id_idx`, але ці виміри не доводять
   bottleneck на цьому обсязі. Це ризик для повторного вимірювання при зміні
   обсягу або розподілу даних, а не підтверджена проблема індексації.

Первинні артефакти для звірки цифр: [Bookings/Auth investigation suite](../../performance/results/investigation-2026-12-15T17-55-18-621Z-suite.json),
[shared purchase repeats](../../performance/results/investigation-2026-12-15T17-55-18-621Z-bookings-shared-1.json),
[shared repeat 2](../../performance/results/investigation-2026-12-15T17-55-18-621Z-bookings-shared-2.json),
[shared repeat 3](../../performance/results/investigation-2026-12-15T17-55-18-621Z-bookings-shared-3.json),
[separate purchase repeats](../../performance/results/investigation-2026-12-15T17-55-18-621Z-bookings-separate-1.json),
[separate repeat 2](../../performance/results/investigation-2026-12-15T17-55-18-621Z-bookings-separate-2.json),
[separate repeat 3](../../performance/results/investigation-2026-12-15T17-55-18-621Z-bookings-separate-3.json),
[Auth run metadata](../../performance/results/investigation-2026-12-15T17-55-18-621Z-auth-1.json),
[Auth verify samples](../../performance/results/investigation-2026-12-15T17-55-18-621Z-auth-1-verify.json) та
[EXPLAIN ANALYZE JSON](../../performance/results/explain-2026-12-15T16-20-16-683Z.json).

## До/після та межі висновку

Tickets-read та purchase/cancel не показали вимірюваного прискорення.
Другий post suite повернув більшість latency близько до pre-extraction
діапазонів; окремий перший post suite мав ширше підвищення latency також на
незмінених Trips SQL і в sampled CPU app/PostgreSQL/k6. Отже, repeat
підтверджує run-to-run шум, але не дає підстав стверджувати ані gain, ані
стійку Bookings-specific регресію. Незначний browse p95 зсув лишився
невизначеним. Детальні значення та джерела наведені в
[звіті порівняння](../05-performance-post-extraction.md).

Post-extraction вимірювання зроблені на dirty worktree з fingerprint
`1a0b52fc5ba2e1a1494d6775ff7ed4a846db58a9ebbdf0ffda65c815b3ed52c5` та
app image digest, зафіксованим у кожному suite. Зараз fingerprint усього
робочого дерева інший: у fingerprint вимірювань було 21 changed/untracked
path, а зараз — ті самі 21 плюс два нові файли звітів. Також після прогонів
оновлювалися документація та package unit-test файл. Перевірка цих змін
підтверджує, що production runtime sources пакета й адаптерів не змінювалися;
post-run зміни коду стосувалися тесту пакета. Отже, збережені виміри
стосуються того самого runtime-коду, але їхній повнодеревний fingerprint
не є fingerprint-ом поточного дерева.

Під час вимірювань `/version.commit` містив Git HEAD
`60e75d7338eeefa3ac8f476541dce95c5355b9a1`, а не commit винесення. Фінальний
commit ще не створено. Після commit треба зібрати застосунок і перевірити
`/version.commit` проти нового SHA; це не вимагає повторного навантажувального
профілю. Post-run документаційні зміни не впливають на runtime-вимірювання.
