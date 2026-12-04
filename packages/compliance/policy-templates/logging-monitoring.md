---
key: logging-monitoring
name: Logging and Monitoring Policy
description: What is logged, how long logs are kept, and how alerts are handled.
evidence: E-GOV-01.10
facts: cloud_provider
---
# Logging and Monitoring Policy

## Purpose

This policy makes sure that {{company}} records the events it needs to find and investigate security issues, and that someone acts on the alerts.

## Scope

This policy applies to production systems on {{cloud_provider}}, the identity provider, source control, and other systems that hold Restricted information.

## Policy

### What is logged

1. Systems log sign-ins and failed sign-ins, changes to access and permissions, administrative actions, changes to production configuration, and access to Restricted information.
2. The audit logs of {{cloud_provider}} are turned on for every account and region in use.
3. Log entries record what happened, when, which account did it, and from where.

### Protecting logs

4. Logs are sent to a central store that the people whose actions they record cannot change or delete.
5. Logs do not contain passwords, keys, tokens or payment card numbers.
6. Logs are kept for at least one year, or longer when the law or a contract needs it.

### Monitoring and alerts

7. Alerts are set for signs of compromise, such as repeated failed sign-ins, the use of root or break-glass accounts, changes to security settings, and unusual data access.
8. Production availability and errors are monitored, with alerts to the on-call engineer.
9. Every alert has an owner who looks at it, and a suspected incident follows the Incident Response Policy.

### Review

10. The alert rules and the people who receive them are reviewed at least every quarter.

## Review

The security lead reviews this policy at least once a year.
