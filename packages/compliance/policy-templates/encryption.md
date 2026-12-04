---
key: encryption
name: Encryption Policy
description: How data is encrypted at rest and in transit, and how keys are managed.
evidence: E-GOV-01.11
facts: cloud_provider, device_management
---
# Encryption Policy

## Purpose

This policy sets out how {{company}} uses encryption to protect information, and how it manages the keys.

## Scope

This policy applies to all systems, devices and services that store or send {{company}} or customer information.

## Policy

### Data at rest

1. Customer data and other Restricted information is encrypted at rest with AES-256 or stronger, in databases, file storage and backups on {{cloud_provider}}.
2. Company laptops use full-disk encryption, enforced through {{device_management}}.
3. Removable media holds Restricted or Confidential information only when it is encrypted.

### Data in transit

4. Data sent over a public network is encrypted with TLS 1.2 or newer. Older protocols and weak cipher suites are turned off.
5. Connections between services inside production are encrypted wherever the service supports it.

### Keys

6. Encryption keys are created, stored and rotated in the key management service of {{cloud_provider}} or another approved key store, never in source code.
7. Access to keys is limited to the services and the few people who need it, and every use is logged.
8. Keys are rotated at least once a year, and at once when a key may be exposed.

### Passwords

9. Passwords are stored only as salted hashes with a slow algorithm, such as bcrypt, scrypt or Argon2.

## Exceptions

A system that cannot meet this policy needs the security lead's approval and an expiry date, and is tracked as a risk.

## Review

The security lead reviews this policy at least once a year.
