# TrustScan Architecture (V3)

## Pipeline Overview
1. URL Input
2. Normalize and validate target
3. Create queued Job
4. Background Worker claims and executes Job
5. Persist report idempotently
6. Mark Job completed only after report persistence succeeds
7. Poll Job Status and retrieve persisted Report

## Component Responsibilities

### Frontend
- accepts URL input and basic validation
- submits scan request
- polls job status endpoint
- renders progress, scorecard, and report details

### Backend API
- validates request and enforces rate limits
- normalizes URL and creates job record
- creates queued jobs and exposes read-only job/report status
- exposes job status, report retrieval, and public read-only report APIs
- enforces access control and policy checks

### TrustScan Execution Layer
- runs passive checks (DNS, TLS, headers, reputation) in the background worker
- enforces a process-level scan concurrency limit
- enforces a shared outbound-operation concurrency limit
- applies per-operation deadlines and one aggregate scan deadline
- aborts HTTP/fetch/TLS operations when the aggregate deadline expires
- bounds external response bodies before JSON parsing
- records per-signal latency and failure category in scan evidence
- writes factor results, scan evidence, and metadata into the report payload
- caches short-lived signal results by normalized URL; cache entries are never treated as proof that a job's report was persisted

### Summary Service
- builds the deterministic readable summary locally from persisted factor inputs
- does not call an external AI service in the TrustScan report path
- summary and confidence are persisted as part of the same report artifact

### Data Layer
- trustscan_jobs: lifecycle state and progress markers
- trustscan_reports: completed analysis artifact with factors, evidence, metadata, and summary
- optional cache (Redis planned) for hot lookups and throttling support

## Reliability Considerations
- atomic job claiming uses a per-attempt lease token
- lease heartbeats prevent healthy long-running jobs from being reclaimed as stale
- ownership-checked completion/failure transitions prevent a replaced worker from changing lifecycle state
- unique report index on jobId prevents duplicate persisted reports
- idempotent report upsert allows safe worker retries
- persisted reports are reconciled before retry execution
- queued/running/failed jobs are recovered on process restart
- bounded recovery batches and dispatch concurrency prevent backlog fan-out
- periodic recovery plus durable retry wakeups prevent future retries from disappearing after restart
- retries for transient external lookup failures
- per-check timeout guards plus a scan-level deadline
- bounded outbound concurrency to protect sockets, DNS, and upstream quotas
- bounded response bodies for external JSON lookups
- latest-state persistence for crash recovery
- short-lived in-memory cache for repeated scans of the same normalized URL

## Security and Safety Controls
- passive scanning only
- target validation and deny rules for prohibited ranges
- per-user and per-IP throttling
- process-level scan and outbound concurrency limits
- aggregate and per-signal network deadlines
- auditable policy gate before background execution
- transient lookup failures produce unavailable evidence rather than malicious verdicts

## Runtime Defaults
The backend supports these optional environment variables:

| Variable | Default | Purpose |
| --- | ---: | --- |
| TRUSTSCAN_SCAN_TIMEOUT_MS | 12000 | Aggregate deadline for one TrustScan execution |
| TRUSTSCAN_MAX_CONCURRENT_SCANS | 2 | Maximum TrustScan executions per Node process |
| TRUSTSCAN_MAX_OUTBOUND_CONCURRENCY | 8 | Maximum concurrent outbound TrustScan operations per Node process |
| TRUSTSCAN_MAX_RESPONSE_BYTES | 262144 | Maximum external response body accepted before JSON parsing |

These are process-local limits. A multi-instance deployment requires an external queue/rate limiter for fleet-wide enforcement.

## Future Scale Direction
- dedicated queue backend
- worker autoscaling by queue depth
- Redis-backed dedupe and response caching
- partitioned storage and retention policies for scan artifacts