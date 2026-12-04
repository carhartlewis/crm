---
key: access-control
name: Access Control Policy
description: How access to systems and data is granted, reviewed and removed.
evidence: E-GOV-01.16
facts: identity_provider
---
# Access Control Policy

## Purpose

This policy makes sure that only authorized people reach {{company}}'s systems and data, and only to the extent their work needs.

## Scope

This policy applies to every account on every system that stores or processes {{company}} or customer information, including production, internal tools and third-party services.

## Policy

### Identity and authentication

1. {{identity_provider}} is the identity provider of {{company}}. Every person has one named account there; shared accounts are not allowed, except service accounts with a named owner.
2. Systems sign people in through {{identity_provider}} with single sign-on wherever the system supports it.
3. Multi-factor authentication is required for {{identity_provider}} and for every system that cannot use it.
4. Passwords are at least 12 characters, unique to each system, and kept in the company password manager.

### Granting access

5. Access follows least privilege and is based on a person's role.
6. Access is requested and approved by the person's manager or the system owner before it is granted, and the approval is recorded.
7. Administrative access is limited to the people who need it, is granted separately from everyday access, and is reviewed every quarter.

### Reviewing and removing access

8. System owners review who has access to their systems at least every quarter and remove access that is no longer needed.
9. When a person leaves, their {{identity_provider}} account is suspended on their last day and their access to every other system is removed within one business day.
10. When a person changes role, access they no longer need is removed within five business days.

### Remote and service access

11. Production systems are reached only through approved, authenticated and encrypted paths.
12. Service accounts and API keys have a named owner, the least privileges they need, and are rotated when a person who knew them leaves.

## Exceptions

Exceptions need the security lead's approval and an expiry date, and are tracked as risks.

## Review

The security lead reviews this policy at least once a year.
