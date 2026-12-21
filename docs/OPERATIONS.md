# Dawaya operations: backup, rollback, incident notes

Production is Cloudflare Pages (`dawaya.online` and `dawaya-pharmacy.pages.dev`), not GitHub Pages. GitHub is source control and CI.

## Change gate
- Changes land by pull request. Required checks should be `verify` and `dependency-review`; promote `audit` and CodeQL to required after existing findings are triaged.
- CI is a gate only when branch protection requires it before merge. A push-triggered CI run after merge is an alarm, because Cloudflare may deploy in parallel.
- Never add secrets to CI. Workflows run read-only except CodeQL security-event upload.

## Uptime
`.github/workflows/uptime.yml` probes the home page, one medicine page, privacy page, pharmacy app, and linking health endpoint every 15 minutes with content checks. It is detection only: GitHub cron can be delayed/dropped and scheduled workflows can be disabled after long repository inactivity. Do not auto-rollback from a failed probe.

## Backup
`.github/workflows/backup.yml` weekly packs only allowlisted public config/rules/docs from the repository into a 90-day GitHub artifact. It deliberately contains no `.env*`, service-account JSON, signing keys, `google-services.json`, Firestore data, chats, prescriptions, or orders.

Important limits:
- Repository rules may differ from live Firebase rules until the owner-authenticated rules deploy gate passes.
- Firestore private data has no automated backup on the free Spark plan. Do not put a Firebase service-account key in a public repository workflow. Revisit owner-authenticated export or Blaze/PITR before real commerce.
- A GitHub artifact is not durable off-platform backup. Monthly: download the latest artifact and mirror-clone both repositories to owner-controlled storage.
- Cloudflare/Firebase console-only settings and secret values are not backed up. Keep an inventory of binding/secret names only, never values, in owner records.

## Rollback: Cloudflare Pages first
1. Cloudflare dashboard -> Workers & Pages -> project -> Deployments -> last known-good production deployment -> Rollback to this deployment.
2. Verify the live site and manually dispatch the Uptime workflow.
3. Immediately open a PR reverting the bad commit(s). A Pages rollback only moves the production pointer; the next merge can redeploy bad code. Never force-push or reset `main`.
4. Record date, commit SHA, Cloudflare deployment ID, and known-good confirmation after risky deploys. Tag known-good commits before risky merges.

Deployment retention is finite, so Git history is the long-term archive.

## Rollback: pharmacy app and Firebase
- Pharmacy web rollback through Pages reaches installed Capacitor shells that load the latest web build. Native rollback requires reinstalling a previous APK. A release-signing key change forces reinstall and must be planned, not done during an incident.
- Firebase rules rollback means redeploying the previous versioned rules with owner authentication, staging and adversarial tests first, then production. Commerce stays closed until the reconciled-rules gate passes.
- There is no Firestore data rollback on Spark. Schema/data changes must be backward-compatible; destructive migrations need an owner-approved manual export first.
- Auth users, Storage files, D1 counters, Worker bindings/secrets, and Cloudflare settings roll back separately or not at all. A Pages rollback does not touch them.

## Account protection checklist (owner)
- Enable 2FA/passkeys on Google, GitHub, and Cloudflare.
- Review GitHub tokens/apps and Cloudflare API tokens; prefer narrow, short-lived credentials.
- Keep the Android release keystore and passwords outside repositories, with an owner-controlled backup.
- Search Console validation/indexing requests remain owner-console actions.
