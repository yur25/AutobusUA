# Spec 05

## Профілювання та винесення модуля в бібліотеку

## Context

### Current State

AutobusUA — NestJS модульний моноліт (`Auth`, `Carriers`, `Trips`, `Bookings`)
із PostgreSQL/`pg`, SQL у repositories, Docker Compose та Makefile. Є
`GET /version` із SHA; відтворюваної performance baseline і команд
`make load`/`make profile` немає.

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

До реалізації — `N/A`; модуль обирається після baseline, не наперед.

### План профілювання

Модельний browse mix: 70% пошуку рейсів, 20% деталей, 10% квитків; окремо
захищене читання, write flow і login/Argon2. Стартові параметри, seed,
розподіл, безпечний reset, метрики та SQL-запити наведено в
[матриці профілювання](../05-performance-profile.md). Це не production
telemetry чи SLA.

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
- **AC-7:** Приватний пакет має typed public contract, отримує ресурси через DI ports і не імпортує application-specific implementations; застосунок споживає лише public API.
- **AC-8:** До/після використовують ті самі дані, версії й профілі; fake та PostgreSQL-адаптер застосунку проходять контрактні тести, а gain підтверджується вимірюванням.
- **AC-9:** ADR та аудит містять цифри, межу/DI й до трьох підтверджених bottleneck/ризиків без вигаданих findings.
- **AC-10:** `/version.commit` відповідає SHA збірки; README, Makefile help і checklist описують команди; frontend tooling не додається.

## Verification

Перевірити `make load` і `make profile` на дозволених/заборонених цілях, seed,
write cleanup та бізнес-інваріанти.
Зберегти k6/ресурсні результати, plans і row counts; порівняти до/після на
однаковій конфігурації. Виконати build, typecheck, релевантні unit/integration/
E2E, перевірити `/version`, ADR, аудит, `git diff --check` і відповідні пункти
[Definition of Done](../../standards/definition-of-done.md) та
[verification checklist](../../standards/verification-checklist.md).

## Open Questions

Немає блокуючих питань. Параметри матриці — стартові та можуть бути зменшені
відповідно до локальних ресурсів; абсолютний SLA не визначається.
