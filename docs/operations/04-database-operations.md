# Database operations for CI/CD

## Structural migrations

Files in `database/migrations` are applied automatically during application
startup, before the HTTP listener accepts traffic. Keep these migrations
transactional, short, and compatible with both the previous and new application
versions. Use expand-and-contract for changes that cannot be made compatible in
one deployment.

Startup migrations define the tables and constraint-backed indexes. Standalone
indexes are maintained separately under `database/index-operations`; do not
add their potentially long-running creation or data backfills to startup
migrations.

## Manual backfills

There are currently no backfill operations. Add each future backfill as a
separate, explicitly invoked script under `database/backfills`; do not run it
from application startup, a structural migration, or GitHub Actions.

Run a backfill from an authorized operator environment against the intended
database, using the checked-out revision that contains the script. Keep the
database connection string outside source control and command history. Scripts
must process bounded batches, commit each batch independently, be safe to
resume, and avoid long-lived locks so normal application reads and writes can
continue. Test the operation against a disposable database and verify
concurrent application reads and writes before using it on staging or
production.

Render Free does not provide One-Off Jobs or shell access. Operators must run
these explicit operations from an authorized environment with database access;
GitHub Actions must never receive staging or production credentials.

## Render Blueprint synchronization

The staging Blueprint has Auto Sync disabled. The Web Service separately
tracks `main` with Auto-Deploy set to `After CI Checks Pass`; ordinary code
deployments do not require a Blueprint sync. When `render.yaml` changes, an
authorized operator must wait for successful CI on `main`, review the
Blueprint changes and their cost, and then run a manual Blueprint sync in
Render. A sync can itself trigger a deployment, so do not sync an unverified
revision.

The Web Service's `DATABASE_URL` is sourced from the Render database through
`fromDatabase`. After rotating the database's default credentials, manually
sync the Blueprint and verify that the Web Service reconnects and
`/health/ready` succeeds. Plan credential rotation to avoid interrupting the
running service; never put connection strings in source control or CI.

## Manual index operations

The seven required standalone indexes are listed in
`database/index-operations/manifest.json`; their individual SQL files use
`CREATE INDEX CONCURRENTLY`. This includes the two partial unique indexes that
enforce one pending carrier application per user and one active ticket per
passenger/trip. Primary-key and ordinary unique-constraint indexes remain in
the structural migration. The unused `user_session_expiry_idx` is not created.

Run index operations manually from an authorized operator workstation, using
the checked-out revision intended for deployment and Render's external
PostgreSQL connection URL. Set `DATABASE_URL` in the operator environment
without putting its secret in command history, then confirm the external host
and database name explicitly:

```bash
make db-indexes DB_OPERATION_TARGET=YOUR_RENDER_EXTERNAL_HOST/autobusua_staging
```

The target must match both the external hostname and database name in
`DATABASE_URL`; replace `YOUR_RENDER_EXTERNAL_HOST` with the host from that URL.
The runner refuses a mismatch and cannot be invoked in manual mode from GitHub
Actions. CI uses the same runner only with the dedicated
`autobusua_test` database. Do not use Render shell or One-Off Jobs.

For initial staging setup, create the Render PostgreSQL database first. Before
creating the public Web Service, start the intended Docker image locally with
the staging connection URL from a private, untracked environment file and
without publishing a host port:

```bash
docker run --detach --name autobusua-staging-bootstrap \
  --env-file "$STAGING_ENV_FILE" autobusua:<release-tag>
```

Its normal entrypoint applies structural migrations using the same mechanism
as staging and future production. Run the index operation from the authorized
workstation, then verify the local container's `/health/ready` returns success:

```bash
docker exec autobusua-staging-bootstrap node -e \
  "fetch('http://127.0.0.1:10000/health/ready').then(r => { console.log(r.status); if (!r.ok) process.exitCode = 1; })"
```

Only then create the public Web Service. Stop and remove the bootstrap
container after verification. For a future index-dependent release, perform
the compatible schema expansion and index operation against staging with the
reviewed release-candidate image before allowing its new code to receive
traffic.

Readiness requires every manifest index to exist in `public`, be valid and
ready, and match the expected uniqueness and canonical `pg_get_indexdef`
definition, including table, access method, keys, ordering, and predicate.
The runner uses the same catalog validation before and after each operation.
The manifest definitions are verified against PostgreSQL 17: when changing an
index or upgrading PostgreSQL, verify the SQL and canonical definitions
together against a disposable database before deployment. An unexpected
definition blocks readiness and requires operator inspection; it is never
automatically dropped. Render routes traffic only after `/health/ready`
succeeds; the previous instance remains active during a failed rollout.

The runner serializes itself with a PostgreSQL advisory lock, performs each
statement outside a transaction, and verifies the catalog after each build.
If a concurrent build fails, it reports the SQLSTATE and does not drop anything
automatically. Inspect the catalog; after confirming the affected index is
safe to remove, use `DROP INDEX CONCURRENTLY` outside a transaction, fix the
cause, and retry. For a failed unique build, first identify and resolve
duplicate rows.

Run each operation against a disposable database before staging. Record the
target database, application commit, index name, outcome, and any recovery
action.

## Seed and initial administrator

Seeds are not run by structural migrations or ordinary deployments. There are
currently no automatic application-data seeds.

The optional bootstrap administrator is an explicit, one-time operation. The
Render Blueprint does not configure `BOOTSTRAP_ADMIN_PHONE` or
`BOOTSTRAP_ADMIN_PASSWORD`. To create the initial staging administrator,
authorized operators may temporarily set both values in Render's environment
configuration and trigger the resulting deployment. The application validates
the credentials and creates the account only if that phone number is unused.
After confirming the account, remove both values. Do not leave them configured
for routine deployments. The same opt-in procedure is separate from structural
migrations and must not be used by CI.
