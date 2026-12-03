# CyberShield System Design (V3)

## Frontend

Stack:
- React + Vite
- route-based UI for auth, reports, AI, community, admin

Responsibilities:
- collect user input and enforce basic client validation
- call backend APIs through configured runtime base URL
- render moderation, reporting, and intelligence workflows
- handle async states, retries, and user-visible error boundaries

## Backend API

Stack:
- Node.js + Express
- modular route/controller structure

Responsibilities:
- auth and role-based authorization
- report lifecycle management
- moderation and admin operations
- policy and rate-limit enforcement
- API aggregation for AI and TrustScan report orchestration

## AI Service

Stack:
- FastAPI

Responsibilities:
- classify suspicious text content
- return risk label and reasoning payload to backend
- remain isolated from main API runtime for independent scaling and deployment

## TrustScan Worker

Status:
- implemented as a background worker service invoked from the TrustScan job lifecycle
- jobs are persisted before execution and claimed atomically with a per-attempt lease token
- lease heartbeats keep active jobs from being reclaimed as stale
- status polling is read-only

Responsibilities:
- claim queued/retryable jobs with ownership-checked lifecycle transitions
- recover persisted reports without rerunning scanners
- schedule retries durably across process restarts
- bound recovery and dispatch concurrency
- run passive URL checks (TLS, DNS, headers, reputation)
- persist exactly one report per job through an idempotent upsert
- mark jobs completed only after a report exists
- mark execution/persistence failures as failed with bounded retries
- recover queued and stale running jobs after process restart
- persist factor evidence, scan metadata, and summary payloads
- cache repeated normalized URL scans for short windows
- keep completion behavior aligned with the public report route and history views

## MongoDB

Primary persistence layer for:
- identity and role data
- reports and moderation state
- community content
- notification and observability records
- TrustScan jobs and reports

## Redis (Planned)

Planned usage:
- queue transport and worker coordination
- request deduplication
- short-lived cache for repeated trust lookups
- burst protection support for high-traffic endpoints

## Queue Jobs

Planned job classes:
- trustscan.execute
- trustscan.recompute-score
- trustscan.enrich-signals

Lifecycle model:
- queued -> running -> completed or failed

## Service Interaction Overview

```text
Client UI
  -> Express API
     -> MongoDB
     -> FastAPI AI
     -> TrustScan Worker
        -> Queue (planned for distributed scaling)
```

## Reliability Principles

- latest-response-wins behavior in high-frequency frontend fetch flows
- strict API base URL discipline across environments
- rate limits on abuse-sensitive routes
- observability endpoints for health, version, and uptime
- explicit policy boundaries for any scanning functionality
