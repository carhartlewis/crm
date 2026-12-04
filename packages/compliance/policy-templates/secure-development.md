---
key: secure-development
name: Secure Development Policy
description: How software is designed, written, reviewed and tested securely.
evidence: E-GOV-01.30
facts: code_host
---
# Secure Development Policy

## Purpose

This policy makes sure that the software {{company}} builds is secure by design, and that security flaws are found and fixed before they reach customers.

## Scope

This policy applies to all code {{company}} writes or runs in production, including infrastructure code and scripts, and to the people who write it.

## Policy

### Design

1. Significant new features and changes to authentication, authorization or data handling get a security review of their design before they are built.

### Source code

2. All source code is kept in {{code_host}}, in repositories that only people at {{company}} can reach. Access follows the Access Control Policy.
3. Secrets (keys, tokens, passwords) are never committed to {{code_host}}. They are kept in an approved secret store, and secret scanning runs on every repository.
4. Every change is reviewed in a pull request, as the Change Management Policy sets out.

### Testing

5. Automated tests run on every pull request.
6. Dependencies are scanned for known vulnerabilities, and the code for common flaws, on every pull request and on a schedule.
7. A penetration test of the product runs at least once a year and after a major change.

### Fixing vulnerabilities

8. Vulnerabilities are fixed within these times from when they are found: critical within 7 days, high within 30 days, medium within 90 days. Low ones are fixed as planned work.
9. A vulnerability that cannot be fixed in time is a risk its owner records and treats.

### Training

10. Engineers complete secure development training when they join and at least once a year after.

## Review

The engineering lead reviews this policy at least once a year.
