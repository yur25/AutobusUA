# Матриця профілювання Spec 05

Документ деталізує сценарії та методику
[Spec 05](./05-performance.md). Частки — відтворювана модель, не production
telemetry.

## Профілі та seed

- **Browse:** 70% `GET /api/v1/trips`, 20% `GET /api/v1/trips/:id`, 10%
  `GET /api/v1/tickets/me`. У пошуку: 50% route substring + час, 30% час,
  20% substring.
- **Захищене читання:** 50% квитки, 30% рейси перевізника, 20% власні заявки;
  перша сторінка, OFFSET та окремо максимальний `pageSize=100`.
- **Запис:** окремі пасажир/рейс на VU, купівля й скасування з унікальним
  `Idempotency-Key`; малий окремий тест на shared trip вимірює row-lock wait.
  Login/Argon2 — окремо, реєстрація не входить до mix.

Seed: 20 000 users, 20 000 trips, 100 000 tickets, 2 000 carrier applications,
10 000 sessions і 20 000 idempotency records. Фіксований seed задає популярні
маршрути/перевізників, 80% майбутніх рейсів, 90% активних квитків і різну
заповненість.

Перший прогін: 5 VU warm-up 60 с; 10 VU × 3 хв; три вимірювані повтори.
Окремий bounded прогін: 5 → 10 → 20 VU. Значення можна знизити за ресурсами
локальної машини. SLA не встановлюється; зберігається кількість samples для
оцінки p99.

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
HTTP latency, SQL duration, очікування `pool.connect()` і PostgreSQL
`wait_event`/lock wait звітуються окремо.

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
