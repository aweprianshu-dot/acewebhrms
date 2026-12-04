# ACE HRMS — Production Readiness Actions

This checklist is intentionally strict. A green CI run is not proof of a healthy Render deployment or a successful production Firebase operation.

## 1. Render environment and Firebase Admin SDK

Required Render environment variable names (never commit their values):
- `FIREBASE_SERVICE_ACCOUNT` — service account JSON, or use Application Default Credentials only when the Render runtime is configured to provide them.
- `PORT` — normally supplied by Render; the Express server must bind to `0.0.0.0`.
- `NODE_ENV=production`.
- Optional mail: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`.
- Optional integrations: `SLACK_WEBHOOK_URL`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`.

Firebase target must match:
- Project: `gen-lang-client-0209720424`
- Firestore database: `ai-studio-workflowosaceweb-f23bec09-9afb-4a68-8d35-a438d22d2192`
- Storage bucket: `gen-lang-client-0209720424.firebasestorage.app`

After deployment, inspect `/api/health`. Require HTTP 200, `adminFirestoreConnected=true`, `storageBucketConfigured=true`, and `storageBucketAccessible=true`. The endpoint must return HTTP 503 when Admin Firestore is disconnected. Do not paste secrets into tickets or chat.

## 2. Payroll and payslip smoke test

Use a dedicated test employee and a non-production test month or an isolated test project. Do not issue duplicate payroll for a real month.
1. Confirm employee salary structure, currency, working days, overtime multiplier, unpaid leave, and approved leave.
2. Run Dry Run and reconcile gross, deductions, overtime, and net pay against a manual calculation.
3. Process one test payroll once; verify one payroll run and exactly one payslip per employee.
4. Attempt a duplicate run and confirm the API/UI refuses to overwrite the existing run.
5. Download the payslip PDF and verify employee identity, pay period, earnings, deductions, and net pay.
6. Confirm employee self-service can only read that employee's payslip and HR access is role-scoped.

## 3. Monitoring screenshot smoke test

Use a consenting test employee account and a test device:
1. Verify email and explicitly accept the monitoring consent.
2. Check in, start the desktop agent, and confirm a heartbeat.
3. Verify a screenshot is recorded only during checked-in working time and is paused during breaks.
4. Confirm the screenshot metadata and image object are stored; test the signed URL from an authorized HR/manager account.
5. Confirm an unrelated employee and unauthorized manager receive 403.
6. Revoke consent and confirm capture stops.
7. Confirm screenshot view is recorded in audit logs.

## 4. Backup and restore

The backup path now copies actual Firebase Storage object bytes into a per-backup `backups/{backupId}/storage/` prefix and stores the original-to-archive paths in the checksummed manifest. Restore copies those objects back, and retention/manual deletion removes the associated archive objects. This is implemented in code, but still requires a production-like emulator test and a disposable-project restore test before it is certified.

Before production restore is certified:
1. Create a manual Firestore backup and download the JSON archive.
2. Verify SHA-256 and preview the restore diff.
3. Restore only into a disposable test project/database first; verify document counts and key fields.
4. Test the implemented object-copy/archive strategy for Storage file contents and its matching restore path.
5. Verify retention cleanup removes both archive and any associated object copies.
6. Never test restore against production data without a separately approved maintenance window and a verified pre-restore backup.

## 5. TOTP MFA

The application already contains client-side TOTP enrollment/challenge code. Project-level TOTP MFA is an Identity Platform configuration, not something a successful Vite build or Firestore emulator test can enable.

Enable TOTP MFA for project `gen-lang-client-0209720424` using the Google Cloud Identity Platform project configuration / Admin SDK project config manager. The service account needs permission to update Identity Platform project configuration. Use the official Google documentation and verify the project-level MFA configuration after the change:

A guarded helper script is now included. After setting the Render/local environment to the correct project and providing an Admin service account with Identity Platform project-config update permission, run:

```bash
ENABLE_TOTP_MFA_CONFIRM=ENABLE_TOTP_MFA npm run enable:totp-mfa
```

The script refuses to run for a different Firebase project or without the explicit confirmation variable. It does not enroll individual employees; each account still needs its own authenticator enrollment.
- https://cloud.google.com/identity-platform/docs/admin/enabling-totp-mfa
- https://firebase.google.com/docs/auth/web/totp-mfa

Before enabling for all users, verify at least one supported sign-in provider, verified email addresses, authorized domains, recovery/admin access, and a test account enrollment + sign-in challenge. TOTP MFA is a project-wide authentication setting and may affect sign-in for enrolled users; do not apply it blindly.

## Release gate

Do not merge this branch into `main` or deploy until:
- Latest branch CI is green.
- Render health checks prove Admin Firestore and Storage access.
- Payroll and payslip smoke tests pass in an isolated test environment.
- Monitoring consent/capture/signed URL/authorization smoke tests pass.
- Firestore backup and restore are verified in a disposable environment.
- Storage file-content backup and restore are implemented and verified.
- TOTP project configuration and a real enrollment/sign-in challenge are verified.
