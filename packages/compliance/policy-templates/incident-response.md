---
key: incident-response
name: Incident Response Policy
description: How security incidents are reported, handled, communicated and learned from.
evidence: E-GOV-01.17
facts: ticketing
---
# Incident Response Policy

## Purpose

This policy makes sure that {{company}} finds, contains and recovers from security incidents quickly, tells the people it must, and learns from each one.

## Scope

This policy applies to every suspected or confirmed security incident that affects {{company}} systems, people or information, including information {{company}} holds for customers.

## Roles

- **The incident lead** runs the response, decides its severity and keeps the record. The security lead is the incident lead unless they name someone else.
- **Responders** are the engineers and system owners the incident lead calls in.
- **Leadership** decides on notices to customers, regulators and the public, with legal advice.

## Policy

### Reporting

1. Everyone reports a suspected incident to the security lead at once. Reporting in good faith is never punished.
2. Every incident is recorded in {{ticketing}}, with its timeline, the actions taken and who took them.

### Severity

3. The incident lead sets a severity: **critical** (customer data exposed, or a production outage), **high** (a likely compromise of a system or account), **medium** (a contained compromise with no data exposed) or **low** (an attempt that failed).

### Response

4. The response follows these steps: identify, contain, eradicate, recover, and review.
5. Critical and high incidents get a responder within one hour, at any time of day.
6. Evidence (logs, images, messages) is kept intact for the investigation.

### Notification

7. Customers affected by a breach of their data are told without undue delay, and within the time their contract or the law sets.
8. Regulators and other authorities are told when the law requires it.

### Learning

9. Every critical and high incident has a written review within ten business days: what happened, why, and the actions that stop it from happening again. Each action is tracked in {{ticketing}} to completion.
10. The response plan is tested with an exercise at least once a year.

## Review

The security lead reviews this policy at least once a year and after every critical incident.
