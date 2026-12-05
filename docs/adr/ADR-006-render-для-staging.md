# ADR-006: Render як платформа для staging

- Status: Accepted
- Date: 2026-12-05
- Deciders: Проєкт AutobusUA
- Technical area: Deployment і hosting
- Related requirements: `docs/specs/04-cicd.md`
- Supersedes: N/A
- Superseded by: N/A

## Context and Problem Statement

Для лабораторного CI/CD потрібне публічне staging-середовище з автоматичним
розгортанням після успішних CI checks. GitHub Actions не повинні мати доступу
до staging/production баз даних і не повинні підключатися через SSH до
production-машини. Staging має працювати з PostgreSQL і підтримувати readiness
checks та контроль версії задеплоєного commit.

Для навчального проєкту важлива відсутність обов'язкової плати. Водночас
безкоштовний hosting не повинен вважатися придатним production-рішенням лише
тому, що його достатньо для демонстрації.

## Decision Drivers

- Інтеграція з GitHub і автоматичний deploy після успішних CI checks.
- Публічний доступ через HTTPS без ручного налаштування сертифікатів.
- Health checks, що затримують передачу трафіку до готовності застосунку.
- Наявність безкоштовних планів для навчального staging.
- Managed PostgreSQL і відокремлення deployment credentials від CI.
- Простота налаштування порівняно з адмініструванням власного VPS.

## Considered Options

### Option 1: Render Free

- Переваги: GitHub auto-deploy може чекати на CI checks; публічний Web Service
  має managed TLS та автоматичне перенаправлення HTTP на HTTPS; є health
  checks, managed PostgreSQL та безкоштовні плани. Render підтримує
  zero-downtime deployment Web Services без persistent disk, зокрема коли нова
  версія проходить health check перед переключенням трафіку.
- Недоліки: Free Web Service засинає після 15 хв без вхідного трафіку та
  потребує близько хвилини для повторного запуску; Free plan не підтримує
  persistent disk, масштабування понад один instance, One-Off Jobs чи
  shell-доступ. Free PostgreSQL має ліміт 1 GB, строк життя 30 днів, не має
  backup або managed connection pooling, може бути перезапущена чи недоступна
  на час maintenance. У workspace може бути лише одна активна Free PostgreSQL.
  Після завершення 30 днів база стає недоступною; після наступних 14 днів
  grace period Render видаляє її разом із даними. Web Service також обмежений
  спільними для workspace годинами, bandwidth і build-pipeline usage;
  вичерпання квот може призвести до призупинення сервісів або нових build-ів,
  а перевищення деяких квот — до оплати за наявності платіжного методу.

### Option 2: Власний VPS з Docker Compose

- Переваги: повний контроль над операційною системою, Docker, мережею,
  політиками зберігання та ресурсами; немає специфічних обмежень Render Free
  щодо sleep, строку життя managed PostgreSQL чи workspace free quotas.
- Недоліки: потрібно самостійно налаштовувати та підтримувати сервер,
  firewall, оновлення ОС і контейнерів, TLS, health checks, логи, моніторинг,
  PostgreSQL, backups, відновлення і deployment. Deployment має окремо
  спроєктувати межі доступу: GitHub Actions не можуть використовувати SSH до
  production-машини, отже потрібен інший безпечний механізм запуску та його
  супровід.

## Decision Outcome

Обрано Render Free для навчального staging: сервіс підключається до GitHub і
відстежує лише `main`, а автоматичне розгортання налаштовується після
успішних CI checks. Web Service надає публічний HTTPS endpoint; Render
PostgreSQL використовується як сховище staging.

Це рішення обмежене навчальним середовищем. Render підтримує zero-downtime
deployment Web Service, якщо persistent disk не підключений: новий instance
проходить startup/health check перед переключенням трафіку, а попередній
продовжує працювати під час rollout. Staging не підключає persistent disk.
Zero downtime під час deployment не є гарантією постійної доступності:
безкоштовний service засинає після періоду бездіяльності, а Render може
перезапустити Web Service чи PostgreSQL та проводити maintenance БД.
Health checks і zero-downtime rollout також не замінюють backward-compatible
migrations.

Документація Render описує zero-downtime deployments без persistent disk,
але Dashboard пропонував Starter з формулюванням, що він також включає
Zero downtime. Це неузгодженість джерел щодо Free: під час одного ручного
повторного deployment staging 194 послідовні запити readiness не виявили
помилок, але ця вибірка не підтверджує платформну гарантію.

Автоматичного production deployment у межах цього рішення немає. Майбутнє
production потребує окремого вибору тарифу та конфігурації, що забезпечують
потрібні доступність, збереження даних, резервне копіювання, місткість,
масштабування й відновлення.

## Positive Consequences

- Staging можна зробити доступним з інтернету без окремого адміністрування VPS.
- Render може запускати deploy після GitHub CI checks без передачі CI доступу
  до бази даних чи production host.
- Managed TLS, health checks і service deploy history спрощують перевірку
  навчального deployment.
- Zero-cost старт дозволяє виконати та продемонструвати лабораторну без
  обов'язкового hosting бюджету.

## Negative Consequences

- Перший запит після idle може затриматися приблизно на хвилину через sleep
  безкоштовного Web Service.
- Zero-downtime стосується rollout без persistent disk, але не усуває
  cold starts після idle чи можливу недоступність під час maintenance/restarts.
- Відсутність One-Off Jobs на Free Web Service обмежує запуск ручних
  адміністративних задач як платформних jobs; для backfills та індексних
  операцій потрібен окремий дозволений адміністративний спосіб виконання.
- Безкоштовна PostgreSQL непридатна для довготривалого зберігання staging
  data: вона має малий фіксований обсяг, закінчується через 30 днів і після
  grace period видаляється.
- Відсутність backups, керованого connection pooling, multi-instance scaling
  та гарантій доступності неприйнятна для production-даних і production SLA.
- Ліміти використання workspace та платформні maintenance/restarts можуть
  спричинити тимчасову недоступність або призупинення навчального середовища.

## Risks and Mitigations

- **Staging sleep або cold start:** прийняти затримку як обмеження навчальної
  демонстрації; не трактувати staging як постійно доступний сервіс.
- **Втрата чи видалення staging data:** не зберігати в базі єдину копію
  важливих даних; заздалегідь враховувати 30-денний строк і не покладатися на
  backups, яких Free PostgreSQL не надає.
- **Плутання zero-downtime deployment із безперервним uptime:** не підключати
  persistent disk, налаштувати health check і враховувати окремо sleep,
  maintenance та платформні restarts. Не покладатися на гарантію Free без
  уточнення суперечності між документацією та Dashboard.
- **Платне перевищення квот:** контролювати спільне споживання workspace та
  умови тарифу; не змінювати спільні billing settings без згоди власника.
- **Несумісність схеми при rollout/rollback:** застосовувати backward-compatible
  expand-and-contract зміни; rollback після успішного deploy ініціювати вручну.
- **Надмірні CI-повноваження:** CI запускає тести тільки на окремій тимчасовій
  БД; Render інтеграція відповідає за staging deploy, GitHub Actions не
  підключається до production через SSH.
- **Перенесення в production без перегляду рішення:** перед production
  розгортанням оцінити paid Render plan або іншу платформу за вимогами до
  uptime, backups, відновлення, ресурсів, спостережуваності та операційної
  підтримки. Render Free прямо не рекомендується Render для production.

## Implications for Architecture

- Модулі: застосунок залишається одним stateless NestJS web service.
- Дані: staging використовує окрему Render PostgreSQL; файлову систему
  контейнера не використовувати для стійкого зберігання даних.
- Інтеграції: Render GitHub integration відстежує `main` та чекає на CI
  checks; HTTPS/TLS і health checks налаштовуються на Web Service.
- Безпека: секрети staging зберігаються у Render environment config; GitHub
  Actions не отримують їх і не мають доступу до staging/production БД.
- Експлуатація: враховувати cold start, 30-денний термін PostgreSQL,
  обмеження квот і відсутність backup; для deployment без простою не
  підключати persistent disk.

## Confirmation

- У Render settings перевірити GitHub repository, branch `main`, auto-deploy
  `After CI Checks Pass`, публічний HTTPS URL, health-check path і відсутність
  persistent disk.
- Після staging deploy звірити `GET /version` із SHA commit у Render deploy та
  перевірити `GET /health/ready`.
- Перевірити, що CI workflow не має staging/production DB credentials і не
  використовує SSH для deployment.
- Під час review production readiness звірити вибраний тариф з офіційними
  обмеженнями Render Free; цей ADR не підтверджує придатність Free plan для
  production.

## References

- [Spec 04: CI/CD](../specs/04-cicd.md)
- [Render Free services and databases](https://render.com/docs/free)
- [Render deploys and CI checks](https://render.com/docs/deploys)
- [Render health checks](https://render.com/docs/health-checks)
- [Render TLS certificates](https://render.com/docs/tls)
- [Render PostgreSQL](https://render.com/docs/postgresql-creating-connecting)
