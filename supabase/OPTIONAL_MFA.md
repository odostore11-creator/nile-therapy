# Optional MFA rollout and recovery

Use an isolated branch for rehearsals. Production changes require approval. Never merge a disposable branch.

## Rehearsal

1. Use an empty hosted branch with approval for its cost and cleanup. Check the branch reference before every change. Disable the copied nile-notify-email cron job immediately and check its run count. The notification and push triggers contain production URLs. Avoid real recipients, bookings, referrals and push subscriptions.
2. Check schema drift. Include the hosted coverage_zones table, zone_code columns and set_request_zone function in the fixture. Compare definer functions, security-invoker views, grants, RLS tables and Edge Function sources with the live project. Never copy staff data or production secrets.
3. Enable Require current password when updating and Prevent use of leaked passwords in the branch Email provider. Keep TOTP optional and allow a second authenticator. Leave the separate recent-login setting unchanged.
4. Apply 20261231062556_optional_mfa.sql transactionally and run tests/optional_mfa_check.sql. Keep the restrictive policy on new protected tables and the verification call at the start of any replacement privileged RPC. Deploy admin-doctors, ai-chat and notify-email with _shared/common.ts and their existing JWT settings. Privileged staff paths validate Auth and read the caller's profile under RLS.
5. Use disposable founder, tech, doctor and partner logins. Verify password-only access, canceled setup, first and backup TOTP, wrong code, refresh, lost primary, removal, re-enrollment and assisted recovery. Compare profile reads, message_contacts, set_request_zone on a nonexistent record, doctor_logins, chat status and email test authorization before enrollment, while a code is pending and after verification. Test private file access as a founder. Use an empty email configuration and no delivery credentials. Never log codes, passwords, access tokens or QR data.
6. Verify the old session cannot read a profile after revocation and removal. Verify fresh login. Exercise account creation and reset for doctor and partner. Verify existing weak login warns and succeeds while reuse as a new password fails. Test missing and incorrect current password and a successful change.
7. Remove test identities, factors and storage fixtures. Compare RPC definitions before migration and after rollback. Check email logs, job runs and remaining branches after deletion.

## Assisted recovery

- Prefer the backup authenticator. Verify it before removing the lost device. Save pending offline work before enrollment, which can invalidate other sessions.
- For total loss, an authorized administrator must independently verify identity using an established staff contact or in person. Never request a code, password or QR image. Stop if identity is uncertain. Confirm the exact account and factor IDs in the trusted admin console.
- Secure the lost device and reset potentially compromised credentials through the approved support process. Revoke all sessions for that account with the service-only revoke_user_sessions operation before removing lost factors through Supabase Auth administration. Confirm revocation and removal. Password reset alone does not remove MFA. Record the operator, time and outcome in the restricted support log.
- Have the staff member sign in afresh, verify normal access and offer voluntary re-enrollment with a second device. Never clear pending local saves to resolve a sign-in issue.

## Approved release order and fallback

- Review the scoped diff and compare deployed versions again. Sync pending work first. Apply the verified SQL and coverage check, then the three functions. Coordinate Email provider settings and publication of the reviewed client in the same release window. The old client cannot supply current_password during password changes. Verify fresh and cached clients, sign-in, permissions and password change before inviting enrollment.
- Before any verified factors exist, pause enrollment and confirm zero factors. Restore the prior client, Email provider settings and functions if needed, then apply rollback/optional_mfa.sql atomically. Verify the original RPC definitions and role permissions. Never roll back account data or passwords.
- Once anyone has enrolled, keep the MFA-capable login, server checks and recovery available. The SQL rollback refuses to run with verified factors. Fix forward or restore a compatible version. Never delete everyone's factors to permit rollback.
