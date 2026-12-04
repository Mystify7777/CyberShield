# Production Smoke Tests

The production smoke suite runs against the **frontend origin**, not the Render API host. This is intentional: it validates the Vercel `/api/*` and `/uploads/*` rewrites as real users reach them.

## Automated trigger

`.github/workflows/production-smoke.yml` validates the smoke script syntax on pull requests, listens for successful GitHub deployment-status events whose deployment environment is `Production`, and supports manual `workflow_dispatch`. The suite is independent of the Vercel build result. A Vercel deployment can be Ready while this workflow fails.

For Vercel deployment events to trigger the workflow, the GitHub repository must receive Vercel deployment-status events. If the integration does not emit them, run the workflow manually with the production frontend origin.

## Required GitHub Actions configuration

Add these repository **Secrets**:

- `CYBERSHIELD_SMOKE_EMAIL`: dedicated, verified, non-admin smoke account email
- `CYBERSHIELD_SMOKE_PASSWORD`: password for that account

Add these repository **Variables**:

- `CYBERSHIELD_PRODUCTION_URL`: canonical frontend origin, for example `https://cyber-shield-eight.vercel.app`
- `CYBERSHIELD_SMOKE_IMAGE_PATH`: known, stable image path beginning with `/uploads/`
- `CYBERSHIELD_SMOKE_EVIDENCE_PATH`: known, stable uploaded report-evidence PDF path beginning with `/uploads/`
- `CYBERSHIELD_SMOKE_TRUSTSCAN_URL`: stable, public HTTP(S) URL approved for repeated TrustScan runs

The image fixture and report-evidence PDF fixture must already exist in the production backend's upload storage and must not be user-private. Do not put credentials, tokens, or signed private URLs in repository variables. Keep the smoke account dedicated to this purpose and grant only ordinary user permissions.

The smoke workflow fails early with the missing variable names if configuration is incomplete. It does not silently skip checks.

## Checks performed

1. Frontend root returns HTML containing the application root.
2. `/api/system/health` returns the expected JSON health contract through the frontend origin.
3. `/api/ai/predict` reaches the AI service and returns a success envelope with a non-empty prediction label.
4. Login issues an access token and a refresh cookie with the production cookie attributes. Refresh rotates both token material and access token.
5. A configured uploaded image resolves through same-origin `/uploads/*`, has an image MIME type, and a non-empty body.
6. Configured report evidence resolves through same-origin `/uploads/*` as a PDF and is checked for its PDF signature.
7. TrustScan is created, polled through queued/running to completed, and its private status response and public report response are checked for the report contract.

The suite deliberately does not register accounts, upload new files, submit reports, change moderation state, or call admin endpoints. TrustScan creation is the one persistent test action; use a dedicated smoke account and a stable, low-impact public target.

## Manual run

From the repository root:

```bash
SMOKE_BASE_URL=https://cyber-shield-eight.vercel.app \
SMOKE_EMAIL=smoke@example.invalid \
SMOKE_PASSWORD='...' \
SMOKE_UPLOAD_IMAGE_PATH=/uploads/<known-image> \
SMOKE_REPORT_EVIDENCE_PATH=/uploads/<known-evidence.pdf> \
SMOKE_TRUSTSCAN_URL=https://example.com \
node scripts/production-smoke.mjs
```

Use real dedicated production values; the example credentials and paths are placeholders.

## Failure interpretation

Each check reports its own flow name and the failing HTTP status or response-contract assertion. A failed production smoke workflow means the release is not verified, even if the Vercel deployment itself is Ready. Diagnose the failing flow before treating the release as healthy.
