---
key: business-continuity
name: Business Continuity and Disaster Recovery Policy
description: How the business keeps running, and how systems are restored, after a disruption.
evidence: E-GOV-01.4
facts: cloud_provider
---
# Business Continuity and Disaster Recovery Policy

## Purpose

This policy makes sure that {{company}} can keep serving its customers through a disruption, and can restore its systems and data within agreed times.

## Scope

This policy applies to the production systems customers depend on, the data they hold, and the people and vendors needed to run them.

## Policy

### Planning

1. {{company}} keeps a business continuity and disaster recovery plan. It names the critical systems, the people who restore them, and the steps to follow.
2. Each critical system has a recovery time objective (how long it may be down) and a recovery point objective (how much data may be lost), approved by leadership.
3. The plan names the vendors critical systems depend on, and how {{company}} works if one of them is not available.

### Resilience

4. Production runs on {{cloud_provider}} across more than one availability zone, so the loss of one data center does not stop the service.
5. Infrastructure is defined as code, so it can be rebuilt in another zone or region.
6. Backups are taken and kept as the Backup Policy sets out.

### Response

7. In a disruption, the incident lead decides when to start the plan, and keeps customers informed through the agreed channels.
8. People can reach each other and the plan when the main systems are not available.

### Testing

9. The plan is tested at least once a year, including a restore of a critical system from backup. The results and any gaps are recorded and fixed.

## Review

The security lead reviews this policy and the plan at least once a year, and after any significant change to production or a real disruption.
