.DEFAULT_GOAL := help

.PHONY: help install dev start build test coverage smoke mutation typecheck lint format format-check verify db-up db-down db-migrate db-indexes perf-smoke load load-full load-calibrate load-pre-extraction profile perf-down perf-reset

PERF_STAGE ?= pilot

help:
	@echo Available targets:
	@echo   install       Install locked dependencies (npm ci)
	@echo   dev           Start the development server
	@echo   start         Start the built application
	@echo   build         Build the application with commit metadata
	@echo   test          Start PostgreSQL, migrate, and run unit/integration/E2E tests
	@echo   coverage      Check CarriersService logical branch coverage
	@echo   smoke         Run E2E smoke tests against the test database
	@echo   mutation      Run scoped Stryker mutation testing
	@echo   typecheck     Type-check application and tests
	@echo   lint          Run ESLint
	@echo   format        Format project files
	@echo   format-check  Check project formatting
	@echo   verify        Run the complete verification pipeline
	@echo   db-up         Start the local PostgreSQL service
	@echo   db-down       Stop local services without removing database data
	@echo   db-migrate    Apply pending PostgreSQL migrations
	@echo   db-indexes    Apply manual indexes (DB_OPERATION_TARGET=<database>)
	@echo   perf-smoke    Start isolated performance stack and run one safe k6 smoke
	@echo   load          Run the short, low-volume 1 VU pilot (default)
	@echo   load-full     Run the full repeated k6 matrix after the pilot
	@echo   load-calibrate Run short arrival-rate and dataset-size calibration runs
	@echo   load-pre-extraction Run a short repeated pre-extraction baseline
	@echo   profile       Run browse load with Node CPU/heap profiles and Docker stats
	@echo   perf-down     Stop the isolated performance stack and preserve its database
	@echo   perf-reset    Remove only the isolated performance stack and its database volume

install:
	npm ci

dev:
	npm run start:dev

start:
	npm start

build:
	npm run build

test:
	docker compose up -d --wait postgres
	npm run db:migrate:test
	npm run db:indexes:test
	npm run test:unit
	npm run test:integration
	npm run test:e2e

coverage:
	npm run test:coverage:carriers

smoke:
	docker compose up -d --wait postgres
	npm run db:migrate:test
	npm run db:indexes:test
	npm run smoke:test

mutation:
	npm run mutation

typecheck:
	npm run typecheck

lint:
	npm run lint

format:
	npm run format

format-check:
	npm run format:check

verify:
	npm run verify

db-up:
	docker compose up -d postgres

db-down:
	docker compose down

db-migrate:
	npm run db:migrate

db-indexes:
	npm run db:indexes -- --target=$(DB_OPERATION_TARGET)

perf-smoke:
	node scripts/performance/run.mjs smoke

load:
	node scripts/performance/run.mjs load $(PERF_STAGE)

load-full:
	node scripts/performance/run.mjs load full

load-calibrate:
	node scripts/performance/run.mjs calibrate

load-pre-extraction:
	node scripts/performance/run.mjs pre-extraction

profile:
	node scripts/performance/run.mjs profile

perf-down:
	node scripts/performance/run.mjs down

perf-reset:
	node scripts/performance/run.mjs reset
