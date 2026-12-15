# Pre-extraction baseline: Spec 05

## Контрольна точка коду

Pre-extraction baseline запускали на чистому робочому дереві:

- Git commit: `60e75d7338eeefa3ac8f476541dce95c5355b9a1`
- Git tree: `3eac8cdc8238006b62c7653eb40e24aaa4497ee2`
- `sourceTreeDirty`: `false`; uncommitted paths: none
- Baseline ID: `pre-extraction-2026-12-15T19-28-51-339Z`
- Результат suite: `passed`, 15/15 вимірюваних повторів
- Час suite: 2026-12-15 19:28:51–19:55:28 UTC

Цей Git commit є незмінною pre-extraction контрольної точкою для порівняння
після винесення. Commit/tree описують точний код, а image IDs — фактично
використані локальні образи.
Результати двох post-extraction запусків наведені в
[окремому звіті порівняння](./05-performance-post-extraction.md).

## Середовище й методика

Тести виконувались тільки на локальній disposable PostgreSQL
`autobusua_perf` (`127.0.0.1:55433`) у Compose project
`autobusua-performance`. Дані синтетичні, large seed; перед кожним write/auth
повтором дані скидалися до того самого seed anchor.

- Seed anchor: `2026-12-15T19:29:32.915Z`
- Row counts: 5 000 users, 5 000 trips, 25 000 tickets, 500 applications,
  2 500 sessions, 5 000 idempotency records
- Warm-up: 30 с перед кожним вимірюваним повтором; вимірювання: 60 с × 3
- Browse: 20 запитів/с; protected: 0,5 запиту/с; tickets-read: 2 запити/с;
  write: 0,1 flow/с (два HTTP-запити за flow); auth: 0,2 login/с
- VU: 1 попередньо виділений, максимум 2
- Версії: host Node.js v24.13.1, PostgreSQL 17.12, k6 0.55.0
- App image ID: `sha256:98e018738efbbe36fc3899a2fd15d6f5fac24ccec20a30c8337f4cbb8044073e`
- Node base image ID: `sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8`
- PostgreSQL image ID: `sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67`
- k6 image ID: `sha256:b24f418fc99a26dd57904c952c03bfaf79462be18508acc45aafa07ff68e7df2`

Для кожного вимірювання збережені k6 summary та raw samples, Docker CPU/RAM
samples, SQL/pool metrics і metadata з commit/tree, seed anchor та image IDs.
Усі 15 повторів мали 0 HTTP-помилок, 0 невдалих checks, 0 DB failures і
0 dropped iterations. Resource guard не зупиняв прогони.

## HTTP latency

Latency у мс. Діапазони показують мінімум–максимум окремих повторів, а не
довірчий інтервал. `N` — кількість HTTP samples за один повтор.

| Профіль | Rate | N/повтор | p50 діапазон | p95 діапазон | p99 діапазон |
| --- | ---: | ---: | ---: | ---: | ---: |
| Browse | 20 запитів/с | 1 201 | 2,93–2,96 | 4,03–4,13 | 4,57–4,72 |
| Protected | 0,5 запиту/с | 30–31 | 4,01–4,22 | 5,04–5,18 | 5,25–5,82 |
| Ticket-list only | 2 запити/с | 121 | 3,79–3,81 | 4,39–4,47 | 4,68–5,17 |
| Write purchase + cancel | 0,1 flow/с | 14 | 7,40–7,78 | 10,25–10,59 | 12,05–12,45 |
| Auth login | 0,2 запиту/с | 12 | 58,80–62,24 | 62,99–67,31 | 63,38–69,69 |

`tickets-read` ізольовано виконував `GET /api/v1/tickets/me`, з розподілом
page/pageSize як у protected read-сценарії. Об'єднані 363 samples:
p50 3,81 мс, p95 4,41 мс, p99 4,94 мс. Окремо в browse mix цей endpoint
мав 384 samples із p50/p95/p99 2,96/3,87/4,15 мс; різниця профілів і
навантаження означає, що ці оцінки треба порівнювати лише з відповідними
профілями після extraction.

Endpoint samples write за трьома повторами:

| Endpoint | N | p50 | p95 | p99 |
| --- | ---: | ---: | ---: | ---: |
| `tickets.purchase` | 21 | 8,05 | 12,65 | 12,91 |
| `tickets.cancel` | 21 | 7,02 | 8,27 | 8,80 |

Низькі sample counts у protected, write та auth не дають надійної оцінки
tail latency для кожного повтору; особливо обережно трактувати їхній p99.

## Tickets read: DB, pool, CPU та RAM

Для окремого `tickets-read` профілю p95 діапазон між повторами:

- `bookings.count_tickets` SQL: 0,34–0,36 мс (121 sample/повтор)
- `bookings.list_tickets` SQL: 0,85–0,87 мс (121 sample/повтор)
- `bookings.tickets_page` pool acquire: 0,02–0,05 мс (121 sample/повтор)
- Максимум вибірок app: 11,29% CPU / 66,16 MiB
- Максимум вибірок PostgreSQL: 3,98% CPU / 41,90 MiB
- Максимум вибірок k6: 1,15% CPU / 14,77 MiB

Це час виконання SQL, окреме очікування pool та вибіркові Docker stats, а не
прямий вимір чистого PostgreSQL CPU чи повне вимірювання lock wait.

Максимуми CPU/RAM серед усіх профілів та повторів: app 26,74% / 110,70 MiB,
PostgreSQL 6,52% / 61,42 MiB, k6 1,79% / 15,14 MiB. Це максимуми вибірок,
не гарантовані пікові значення між ними.

## Висновок і межі застосування

Цей набір є точним pre-extraction контролем для відповідних коротких
профілів, включно з окремим читанням квитків. Він дає три повтори, raw
samples та runtime image IDs, але 60-секундні профілі й низькі rates деяких
endpoint-ів мають обмежену статистичну потужність. Це локальна модель, не
production SLA і не доказ production bottleneck.

Для post-extraction повторити той самий seed anchor, rates, тривалість,
warm-up, VU limits та версії/образи інфраструктури. Зафіксувати новий app
image ID для нового коду, а потім зіставити endpoint p50/p95/p99, sample
counts, розкид, CPU/RAM, SQL і pool waits. Наявні результати не
перезаписувати. Якщо сигнали вказують на регресію, застосувати порядок дій із
[ADR-007](./adr/ADR-007-bookings-workspace-package.md).

Runner приймає `PERF_SEED_ANCHOR` для точного відтворення seed. У PowerShell:

```powershell
$env:PERF_SEED_ANCHOR = "2026-12-15T19:29:32.915Z"
make load-pre-extraction
Remove-Item Env:PERF_SEED_ANCHOR
```

Кожен новий запуск створює suite з окремим ID; попередні результати не
перезаписуються.

## Артефакти

Сирі файли suite зберігаються локально у `performance/results` (папка
виключена з Git):

- [Suite summary](../performance/results/pre-extraction-2026-12-15T19-28-51-339Z-summary.json)
- [Ticket-read repeat 1 metadata](../performance/results/pre-extraction-2026-12-15T19-28-51-339Z-tickets-read-repeat-1.json)
- [Ticket-read repeat 1 k6 summary](../performance/results/pre-extraction-2026-12-15T19-28-51-339Z-tickets-read-repeat-1-summary.json)
- [Ticket-read repeat 1 raw samples](../performance/results/pre-extraction-2026-12-15T19-28-51-339Z-tickets-read-repeat-1-summary-samples.json.gz)
- [Ticket-read repeat 1 DB metrics](../performance/results/pre-extraction-2026-12-15T19-28-51-339Z-tickets-read-repeat-1-summary-database-metrics.json)
- [Ticket-read repeat 1 Docker stats](../performance/results/pre-extraction-2026-12-15T19-28-51-339Z-tickets-read-repeat-1-docker-stats.csv)
