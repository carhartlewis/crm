---
key: change-management
name: Change Management Policy
description: How changes to production systems are planned, reviewed, tested and released.
evidence: E-GOV-01.6
facts: code_host, ticketing
---
# Change Management Policy

## Purpose

This policy makes sure that changes to {{company}}'s production systems are planned, reviewed, tested and traceable, so they do not harm security or availability.

## Scope

This policy applies to changes to production code, infrastructure, configuration and data stores.

## Policy

1. Every change has a record in {{ticketing}} or a pull request in {{code_host}} that says what changes and why.
2. Code and infrastructure changes are made in {{code_host}} and reach production only through a pull request.
3. Another engineer reviews and approves every pull request before it merges. Authors cannot approve their own changes.
4. The main branch in {{code_host}} is protected: direct pushes, force pushes and merges without approval and passing checks are blocked.
5. Automated tests and security checks run on every pull request, and a change merges only when they pass.
6. Changes reach production through the automated deployment pipeline. Manual changes to production are emergency changes.
7. Development and test environments are separate from production, and do not hold production customer data.
8. Changes that carry significant risk have a rollback plan before they are released.

### Emergency changes

9. An emergency change may be released before review to restore service or fix a critical vulnerability. It is reviewed and recorded in {{ticketing}} within one business day.

### Records

10. The history of {{code_host}} and {{ticketing}} is kept as the record of who changed what, when, and who approved it.

## Review

The engineering lead reviews this policy at least once a year.
