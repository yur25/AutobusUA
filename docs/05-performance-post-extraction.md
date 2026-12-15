# Post-extraction comparison: Spec 05

## Code and environment

The pre-extraction reference is
[`pre-extraction-2026-12-15T19-28-51-339Z`](../performance/results/pre-extraction-2026-12-15T19-28-51-339Z-summary.json).
Two post-extraction suites used the same large synthetic seed anchor,
`2026-12-15T19:29:32.915Z`, and the same 30-second warm-up plus 60-second
measurement × 3 per profile:

- `pre-extraction-2026-12-15T20-05-44-270Z` — passed, 15/15 runs
- `pre-extraction-2026-12-15T20-33-52-870Z` — passed, 15/15 runs

The runner retains its original `pre-extraction` suite naming; these two runs
are post-extraction runs, identified by their source fingerprint and app image.
The existing pre-extraction artifacts were not modified.

All runs used local disposable PostgreSQL `autobusua_perf`, Node.js v24.13.1,
PostgreSQL 17.12, k6 0.55.0, and the same base images:

- App image before: `sha256:98e018738efbbe36fc3899a2fd15d6f5fac24ccec20a30c8337f4cbb8044073e`
- App image after: `sha256:b05f77d954362885d245ab884af3e762ce85964b4d1635b25348fb41e1854c3d`
- Node base: `sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8`
- PostgreSQL: `sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67`
- k6: `sha256:b24f418fc99a26dd57904c952c03bfaf79462be18508acc45aafa07ff68e7df2`

The extraction worktree was dirty for both post runs. Its recorded
`sourceTreeSha256` was
`1a0b52fc5ba2e1a1494d6775ff7ed4a846db58a9ebbdf0ffda65c815b3ed52c5`
(`sourceTreeDirty: true`); both runs used Git HEAD
`60e75d7338eeefa3ac8f476541dce95c5355b9a1`. Therefore `/version.commit`
identifies that HEAD, while the source fingerprint and app image digest
identify the uncommitted post-extraction build.

The explicit seed anchor was supplied with `PERF_SEED_ANCHOR`; the runner
records it in suite metadata. Each suite records all k6 summaries and raw
samples, per-run DB/pool metrics, Docker CPU/RAM samples, image IDs, versions,
and source fingerprints. Across both suites there were zero HTTP failures,
failed checks, DB failures, and dropped iterations. No resource guard stopped
either run.

## HTTP latency

Values are milliseconds and show the min–max range across three repeats for
each suite. These ranges are observed run-to-run ranges, not confidence
intervals. `N` is the approximate HTTP sample count per repeat.

| Profile | Rate; N/repeat | Pre-extraction p50/p95/p99 | Post suite 1 p50/p95/p99 | Post suite 2 p50/p95/p99 |
| --- | --- | --- | --- | --- |
| Browse | 20 req/s; 1,200–1,201 | 2.93–2.96 / 4.03–4.13 / 4.57–4.72 | 3.86–4.82 / 5.40–6.02 / 6.30–6.56 | 3.44–3.49 / 4.41–4.48 / 4.91–5.02 |
| Protected | 0.5 req/s; 30–31 | 4.01–4.22 / 5.04–5.18 / 5.25–5.82 | 5.00–5.18 / 6.18–6.54 / 6.34–6.79 | 4.11–4.22 / 4.67–5.01 / 4.77–5.22 |
| Tickets read | 2 req/s; 120–121 | 3.79–3.81 / 4.39–4.47 / 4.68–5.17 | 3.83–4.21 / 4.23–5.38 / 4.50–5.60 | 3.82–3.95 / 4.41–4.60 / 4.68–4.90 |
| Purchase + cancel | 0.1 flow/s; 12–14 | 7.40–7.78 / 10.25–10.59 / 12.05–12.45 | 7.92–8.44 / 10.13–11.78 / 11.46–12.63 | 7.57–7.81 / 10.18–11.80 / 11.82–12.79 |
| Auth login | 0.2 req/s; 12–13 | 58.80–62.24 / 62.99–67.31 / 63.38–69.69 | 60.29–63.61 / 63.44–68.46 / 64.33–70.11 | 58.50–60.12 / 62.96–64.40 / 64.25–65.17 |

The write and auth profiles have low sample counts, so their p99 values are
particularly imprecise.

## Tickets-read SQL, pool, CPU, and RAM

| Measure | Pre-extraction | Post suite 1 | Post suite 2 |
| --- | ---: | ---: | ---: |
| `bookings.count_tickets` SQL p95 | 0.34–0.36 ms | 0.37–0.44 ms | 0.35–0.39 ms |
| `bookings.list_tickets` SQL p95 | 0.85–0.87 ms | 0.86–1.04 ms | 0.85–0.87 ms |
| `bookings.tickets_page` pool acquire p95 | 0.02–0.05 ms | 0.03–0.03 ms | 0.02–0.02 ms |
| Maximum sampled app CPU / RAM | 11.29% / 66.16 MiB | 14.62% / 64.68 MiB | 13.02% / 49.87 MiB |
| Maximum sampled PostgreSQL CPU / RAM | 3.98% / 41.90 MiB | 4.15% / 55.95 MiB | 4.29% / 43.43 MiB |

Across all profiles in the post suites, sampled maxima were 30.03% CPU /
101.90 MiB for the app, 8.42% / 76.31 MiB for PostgreSQL, and 3.20% /
16.02 MiB for k6. These are Docker samples, not continuous host-level
measurements.

## Findings and limitations

- The extracted Bookings read path preserved the shared count/page snapshot.
  The dedicated integration test inserts a ticket between those statements
  and confirms that the returned page and count still reflect one snapshot.
- The tickets-read p95 ranges from the second post suite are close to the
  pre-extraction range; SQL execution and pool acquisition do not show a
  sustained material increase. Purchase/cancel p95 ranges overlap the
  pre-extraction range. No measurable performance gain is demonstrated.
- The first post suite was slower in browse and protected, but the second
  repeated suite moved substantially closer to pre-extraction. In the first
  post suite, SQL p95 for unchanged Trips operations also increased
  (`trips.search_page.trips.count_search`: 2.34–2.65 ms versus 1.81–1.84 ms
  before extraction), along with sampled CPU on app, PostgreSQL, and k6.
  This broad shift and its reduction on repeat are consistent with
  run-to-run environment noise; they do not isolate an extraction-caused
  regression.
- Browse p95 in the second post suite remains about 0.3–0.45 ms above the
  pre-extraction range. The sample is insufficient to attribute that small
  difference to Bookings extraction, particularly because browse includes
  multiple modules and the first post suite showed broader latency elevation.
- The pre run had a clean worktree; both post runs used the same dirty source
  fingerprint, seed, versions, base images, rates, durations, and VU limits.
  The same app image digest was used by both post suites. Image digest
  differences are expected because the application code changed.

Conclusion: extraction passed correctness and reproducibility checks. The
measurements do not establish a performance improvement or a repeatable
Bookings-specific regression. The small browse shift and the limited sample
counts remain caveats; do not treat these local short profiles as production
SLA or capacity evidence.

## Raw artifacts

Raw suites are kept outside Git under `performance/results/`:

- [Pre-extraction reference](../performance/results/pre-extraction-2026-12-15T19-28-51-339Z-summary.json)
- [Post suite 1](../performance/results/pre-extraction-2026-12-15T20-05-44-270Z-summary.json)
- [Post suite 2](../performance/results/pre-extraction-2026-12-15T20-33-52-870Z-summary.json)
