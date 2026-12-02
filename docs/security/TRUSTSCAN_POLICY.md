# TrustScan Policy

## Purpose
Define what TrustScan is allowed to do and what it must never do.

## Allowed
- HTTP response header checks
- TLS certificate checks
- passive reputation checks
- DNS analysis
- public threat intelligence correlation

## Restricted
- brute force attempts
- exploit attempts
- intrusive scanning
- authenticated penetration testing
- credential stuffing or login probing
- denial-of-service style traffic generation

## Enforcement Rules
- all scans must pass URL and target validation before execution
- only HTTP(S) targets are accepted
- IP literals and DNS results resolving to loopback, private, link-local, multicast, reserved, documentation, shared-address, or other non-public ranges are rejected
- mixed public/private DNS answers are rejected
- outbound HTTP and TLS connections use the validated address rather than performing a second unrestricted DNS resolution
- redirects are revalidated against the same target policy at every hop and are limited to 5 redirects
- outbound header checks have a 7-second timeout and discard response bodies after headers are received
- reputation lookups have a 5-second abort timeout
- user-facing target-policy failures do not expose internal destination details
- rate limits are enforced per user and IP
- policy violations are logged for admin review

## User Transparency
- UI must clearly label TrustScan as passive analysis
- reports must include explanation boundaries
- users must not be promised exploit validation or penetration outcomes

## Legal Boundaries
- TrustScan is a defensive, passive analysis feature
- TrustScan must not perform actions that could be interpreted as unauthorized access attempts
- operating regions and regulations should be reviewed before enabling new checks

## Change Control
Any expansion of checks beyond passive analysis requires:
1. security review
2. legal review
3. policy update
4. explicit release note entry


## Public Report Privacy

TrustScan public sharing is explicit and revocable. Persisted reports remain public by default to preserve the existing share-link behavior, while the authenticated owner can disable `isPublic` to revoke access.

The public report endpoint returns an allowlisted presentation DTO only. It does not expose:
- user identifiers
- job identifiers
- report visibility state
- internal scan metadata
- unapproved database properties

Owners can revoke public visibility through the protected report visibility endpoint. A revoked report is no longer addressable through the public endpoint.
