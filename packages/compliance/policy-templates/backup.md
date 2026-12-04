---
key: backup
name: Backup Policy
description: How production data is backed up, protected and restored.
evidence: E-GOV-01.4
facts: cloud_provider
---
# Backup Policy

## Purpose

This policy makes sure that {{company}} can restore its production data after loss, corruption or a disaster, within its recovery objectives.

## Scope

This policy applies to production databases, file storage and the configuration needed to rebuild production on {{cloud_provider}}.

## Policy

1. Production databases are backed up at least daily, with point-in-time recovery where {{cloud_provider}} supports it.
2. Backups are encrypted, as the Encryption Policy sets out, and kept in a separate location or account from the data they protect.
3. Backups are kept for at least 30 days, or longer when the law or a contract needs it, and are then deleted.
4. Access to backups is limited to the people and services that run them, and deleting a backup needs more than one person or a waiting period.
5. Backup jobs are monitored, and a failed backup alerts the on-call engineer.
6. A restore from backup is tested at least once a year, and the time it took and the data it recovered are recorded against the recovery objectives of the Business Continuity and Disaster Recovery Policy.
7. Infrastructure and configuration are kept as code in source control, so production can be rebuilt as well as its data restored.

## Review

The engineering lead reviews this policy at least once a year.
