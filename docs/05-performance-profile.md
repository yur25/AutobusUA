# Матриця профілювання Spec 05

Документ деталізує сценарії та методику
[Spec 05](./specs/05-performance.md). Частки — відтворювана модель, не production
telemetry.

## Профілі та seed

- **Browse:** 70% `GET /api/v1/trips`, 20% `GET /api/v1/trips/:id`, 10%
  `GET /api/v1/tickets/me`. У пошуку: 50% route substring + час, 30% час,
  20% substring.
- **Захищене читання:** 50% квитки, 30% рейси перевізника, 20% власні заявки;
  page 1/pageSize 20 (60%), page 2/pageSize 20 (20%) і page 1/pageSize 100
  (20%).
- **Запис:** окремі пасажир/рейс на VU, купівля й скасування з унікальним
  `Idempotency-Key`, що містить run ID; окремий тест на спільному рейсі
  обмежений 5 flows/s (до 10 HTTP-запитів/с) і 5 VU максимум на 60 с,
  вимірює PostgreSQL lock waits через вибірку `pg_stat_activity` приблизно
  кожні 100 мс. Після seed для п'яти різних валідних VU-сесій підбирається
  один майбутній рейс із принаймні п'ятьма вільними місцями, на якому жоден
  з цих користувачів не має активного квитка; seed при цьому не змінюється.
  Login/Argon2 — окремо, реєстрація не входить до mix.

У сценаріях читання, авторизації та звичайного запису застосовується
`constant-arrival-rate`, а не необмежений `constant-vus`. Ліміт 1 VU
попередньо виділений і максимум 2 VU; arrival rate фіксується як ітерації за
хвилину, duration та rate зберігаються у metadata. Browse та protected мають
один HTTP-запит за ітерацію; login — один запит; write iteration виконує
купівлю і скасування (два запити). Окремий contention-профіль навмисно зберігає
arrival rate 5 flows/s і максимум 5 VU для тесту конкурентного запису.

`make load` за замовчуванням виконує лише початковий pilot: seed 1/100
початкового обсягу — 200 users, 200 trips, 1 000 tickets, 20 carrier
applications, 100 sessions і 200 idempotency records — та read-only browse
протягом 15 с при 60 ітераціях/хвилину (1 запит/с). Це перевірка інструмента,
не baseline і не підстава для вибору модуля.

Перед винесенням модуля `make load-pre-extraction` запускає короткий контрольний
baseline на large seed. Для browse, protected, ticket-list, write та auth
профілів виконується по три 60-секундні повтори з 30-секундним warm-up перед
кожним повтором. Окремий `tickets-read` ізольовано вимірює
`GET /api/v1/tickets/me` при 2 запитах/с — це 10% browse rate 20 запитів/с —
та використовує таку саму частку розмірів сторінок, як protected сценарій.
Write й auth отримують reset seed після warm-up та перед кожним повтором.
Зберігаються сирі HTTP samples, endpoint percentiles, CPU/RAM, SQL і pool
метрики, seed anchor, Git commit/tree, стан worktree та Docker image IDs.
Запланований час навантаження — 22,5 хвилини, без урахування початкового build
і seed. Це порівняльна контрольна точка для extraction, не SLA і не заміна
повної baseline матриці.

`make load-calibrate` виконує окремий короткий послідовний план:

1. Browse на pilot seed: 30, 60 і 120 ітерацій/хвилину (0.5, 1 і 2 запити/с),
   по 30 с кожен.
2. Оцінка обсягу при незмінних 60 ітераціях/хв: medium seed (1 000 users,
   1 000 trips, 5 000 tickets) і large seed (5 000 users, 5 000 trips,
   25 000 tickets), по 30 с. Pilot вже виміряний на кроці 1.
3. На pilot seed: protected 30/хв (0.5 запиту/с), login 12/хв
   (0.2 запиту/с), write 6/хв (0.1 циклу/с, до 0.2 HTTP-запитів/с),
   кожен 30 с. Змінювальні сценарії скидають dataset перед виконанням.

Запланований час навантаження — 4 хвилини; з підготовкою seed, Docker,
виміром ресурсів та зупинками очікувано близько 6–9 хвилин. Runner припиняє
калібрування після першого сценарію з `dropped_iterations`; k6 thresholds
зупиняють прогін при HTTP/check помилках. Кожен підпрогін має власні summary,
DB metrics, CPU/RAM samples і metadata, а suite summary записується після
кожного кроку, щоб зберегти частковий результат у разі помилки.

Для додаткової перевірки темпу на large seed команда
`node scripts/performance/run.mjs calibrate large-rates` послідовно запускає
browse по 30 с на 2, 5 і 10 запитах/с. Це окреме калібрування, не baseline;
діють ті самі обмеження VU, збирання метрик та умови зупинки між кроками.
Окрему 30-секундну перевірку 20 запитів/с на large seed можна повторити
командою `node scripts/performance/run.mjs calibrate large-20`.

`make load-full` або `make load PERF_STAGE=full` використовує large seed:
5 000 users, 5 000 trips, 25 000 tickets, 500 applications, 2 500 sessions
і 5 000 idempotency records. Browse — 20 запитів/с протягом 6 хв × 3;
protected — 0.5 запиту/с, write — 0.1 циклу/с і auth — 0.2 login/с, кожен
по 3 хв × 3. Перед кожним повтором є 60 с warm-up на тому самому процесі;
write/auth повторно отримують чистий seed після warm-up. Для browse додатково
виконується послідовність 0.5/1/2 запити/с по 60 с на крок.

Для захисту локальної машини k6 перериває тест при failed checks/HTTP,
`dropped_iterations` або загальному p95 понад 2 с після 10 с; це технічні
межі зупинки, а не SLA. Монітор Docker зупиняє поточний k6 при перевищенні
512 MiB будь-яким контейнером, понад 100% CPU протягом трьох послідовних
вибірок або помилці збирання метрик. Вибірковий моніторинг не гарантує
виявлення кожного короткого піка чи навантаження інших процесів машини.
Suite summary оновлюється після кожного завершеного повтору; помилка зупиняє
матрицю. Окремий `make profile` використовує той самий seed і browse rate,
але інструментований Node процес не входить до latency baseline.
Щоб повторити лише contention з anchor попереднього baseline, виконайте
`node scripts/performance/run.mjs contention <baseline-id>`. Аналогічно
`node scripts/performance/run.mjs profile <baseline-id>` запускає окреме
CPU/heap профілювання з тим самим anchor. Обидві команди зберігають нові
результати з посиланням на baseline та не перезаписують його артефакти.

Для перевірки конкуренції за останнє місце команда
`node scripts/performance/run.mjs last-seat <baseline-id>` готує окремий
disposable seed і зменшує місткість одного обраного рейсу до кількості вже
зайнятих місць плюс одне. Протягом 60 с щосекунди `http.batch` одночасно
надсилає п'ять запитів від різних користувачів: очікуються рівно одна покупка
і чотири HTTP 409 з причиною відсутності місць. Квиток переможця скасовується
перед наступним пакетом. Після тесту перевіряються місткість, зайнятість і
кількість активних квитків; сирі часові метрики мають підтвердити перекриття
покупок у кожному пакеті. Це окремий конкурентний сценарій, а не повторення
попереднього рівномірного 5 flows/s профілю.

## Ізоляція, метрики та SQL

Використовувати окремі Compose project, volume та `autobusua_perf`, не
звичайний Compose volume і не `autobusua_test`. Команди перевіряють allowlist
локального host/БД до SQL; інші hosts/БД відхиляються. Seed задається явно,
write fixtures маркуються run ID, кожен повтор починається з того самого
dataset. Reset торкається тільки performance project. Не зберігати секрети в
source, логах чи shell history; staging/production не використовувати.

Зберігати SHA, версії Node.js/PostgreSQL/k6, параметри, row counts, HTTP
samples, throughput, errors, p50/p95/p99 і розкид. Docker `stats` фіксує
CPU/RAM app, PostgreSQL і k6; `--cpu-prof`/`--heap-prof` виконуються окремо.
Performance Compose вмикає структуровані DB-метрики: `database.query.completed`
записує час виконання SQL, а `database.pool.acquire.completed` — окреме
очікування клієнта з pool. Між прогонами app-процес перевідтворюється для
ізоляції логів, але PostgreSQL і seed зберігаються; час запуску app не входить
до k6-вимірювань. Runner зберігає ці події окремо від HTTP latency та вибірок
PostgreSQL `wait_event`/lock wait. Сирі k6 samples вимірюваних повторів
зберігаються у стисненому JSON із endpoint tags для підрахунку counts і
percentiles кожного endpoint та об'єднаної вибірки.
Перед запуском перевіряти, що `/version` у performance-застосунку повертає
очікуваний Git SHA; метадані також зберігають SHA-256 зміненого worktree, якщо
він не чистий.

На тому самому seed виконати `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` і
зафіксувати точні row counts для:

- пошуку рейсів із route/date-фільтрами та без;
- квитків зі статусом і без нього;
- заявок власника й адміністративного списку;
- рейсів перевізника та lookup-ів сесії.

Звіт містить запит/параметри, estimated/actual rows, loops, buffers, sort і
scan/index paths. `EXPLAIN ANALYZE` змінювальних запитів — тільки з rollback у
транзакції. Sequential scan оцінюється з урахуванням розміру таблиці й
селективності.

Команда `node scripts/performance/run.mjs explain <baseline-id>` відновлює
large seed з anchor baseline і зберігає окремий JSON із планами, SQL,
параметрами, row counts, визначеннями індексів і версією PostgreSQL.
Для двох змінювальних запитів виконується rollback із перевіркою стану.
Фактичний час `now()` у планах відповідає моменту цього окремого запуску,
а не часу оригінального baseline.

Зведення зібраних baseline-артефактів наведено в
[окремому звіті](./05-performance-baseline.md).
Результати додаткової перевірки Auth і Bookings наведено в
[окремому дослідженні](./05-performance-investigation.md).
