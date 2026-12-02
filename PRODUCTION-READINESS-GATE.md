# Production Readiness Gate — ACE HRMS

This checklist is intentionally stricter than a successful frontend build. A green CI run does **not** by itself certify the live Firebase project, payroll calculations, desktop monitoring, or legal compliance.

## Automated gates

- [ ] GitHub Actions CI passes on the release commit.
- [ ] TypeScript check passes.
- [ ] Vite production build passes.
- [ ] HRMS, desktop-agent, leave-security and backend-admin tests pass.
- [ ] Firestore rules static verification passes.
- [ ] Firebase Emulator integration tests run in CI (the current local test record notes a skip when Java is unavailable; CI should install a supported JRE and run this suite).

## Live Firebase and hosting gates

- [ ] Confirm the production Firebase project ID, Firestore database ID, Storage bucket and region match the deployment configuration.
- [ ] Confirm production service-account credentials are stored only as hosting secrets; never commit service-account JSON or private keys.
- [ ] Verify Admin SDK server writes separately from client Firestore rules (Admin SDK bypasses Firestore rules).
- [ ] Deploy and test Firestore and Storage rules against the production project after reviewing the diff.
- [ ] Verify Storage upload, private object access, signed URL expiry, retention deletion and backup restore in a non-production test environment first.
- [ ] Confirm scheduled jobs are single-instance or protected against duplicate execution across multiple server instances.
- [ ] Verify health checks, SMTP delivery, error logging, alerting and rollback procedure on the actual hosting provider.

## HR and payroll acceptance tests

- [ ] Test day shifts, overnight shifts crossing midnight, daylight/time-zone boundaries, breaks, holidays, weekly offs, late marks, half-days and overtime using Asia/Kolkata.
- [ ] HR approves payroll only after a dry-run reconciliation; verify rounding, proration, LWP, advances, reimbursements, allowances and deductions.
- [ ] Configure statutory deductions (PF, ESI, PT, TDS, etc.) only against current company applicability and reviewed rules; do not assume one universal rate.
- [ ] Verify payslip visibility: employee sees only their own; authorized payroll roles see only permitted records.
- [ ] Test joiner, probation, confirmation, transfer, resignation, exit and full-and-final workflows.
- [ ] Verify leave accrual, carry-forward, year reset, cancellation/refund, half-day and short leave with real test accounts.

## Monitoring and privacy acceptance tests

- [ ] Obtain documented employee notice and valid consent before enabling monitoring.
- [ ] Confirm monitoring is off before check-in, after check-out, during breaks, and immediately after consent withdrawal.
- [ ] Verify capture permissions and behavior separately on each supported operating system.
- [ ] Restrict screenshots and active-window metadata to explicitly authorized roles; log every view and export.
- [ ] Verify retention cleanup, deletion requests, incident response and access review.
- [ ] Have the monitoring policy and employment/privacy practices reviewed for applicable law, including India's DPDP framework where applicable.

## Security and operations

- [ ] Enable and test MFA for privileged accounts.
- [ ] Review role assignment, invitation, deactivation and recovery flows; test that no user can self-elevate privileges.
- [ ] Review rate limits, session expiry, CSRF/CORS policy, input validation, file upload limits and dependency vulnerabilities.
- [ ] Test password reset, email verification, account lockout and privileged account recovery.
- [ ] Verify immutable audit logs, timestamp integrity and least-privilege access.
- [ ] Perform a restore drill from a recent backup and record recovery time and data loss window.
- [ ] Confirm backups are encrypted, private, retained according to policy and restorable independently of the production app.

## Release rule

Do not call the product production-ready until all applicable gates above are checked with evidence. Keep payroll and employee monitoring disabled for general rollout until their live acceptance tests and policy approvals pass. Use a staged rollout with test employees before company-wide activation.
