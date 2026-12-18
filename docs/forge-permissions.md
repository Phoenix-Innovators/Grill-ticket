# Grill Lab Forge permissions (SEC-08)

**Status:** v1 baseline as of PR merging this document. Re-review when `grill-lab/manifest.yml` changes.

**Manifest:** `grill-lab/manifest.yml`  
**References:** [Forge permissions](https://developer.atlassian.com/platform/forge/manifest-reference/permissions/), issue [#87](https://github.com/Phoenix-Innovators/Grill-ticket/issues/87), epic [#79](https://github.com/Phoenix-Innovators/Grill-ticket/issues/79)

## v1 product scope (Dec 2026)

v1 needs read access to the **current Jira issue** and **Forge-hosted storage** (including Forge SQL). v1 does **not** include Confluence, repository file access, or live AI calls in the manifest until those features ship and are reviewed.

## Scopes (`permissions.scopes`)

| Scope | Read / write | Feature that needs it | v1? | Notes |
| --- | --- | --- | --- | --- |
| `storage:app` | App-scoped storage (read/write in app code) | Forge SQL, saved sessions, drafts, jobs, spending records | Yes | Required for the `sql` module and app persistence. Not per-user: the app must enforce row access in resolvers (see [schema](db/schema.md)). |
| `read:jira-work` | Read | Load the open issue for Grill session / AI context | Yes | Added with BE-02 (#11 / #149). Use `asUser()` for Jira API calls so Jira enforces the viewer’s access. `grill-lab/src/sources/jira-source.js` defines what may be sent to AI; those rules are **pending SEC-02 / #34 approval** before production AI use (see `PENDING #34 APPROVAL` in that file). |

### Scopes not requested (v1)

| Scope / capability | Why omitted |
| --- | --- |
| `read:confluence-content.*` / Confluence scopes | Context Lab source access is v2. |
| Jira write scopes | Approval and ticket edits use explicit flows later; not required for read-only panel + mock UI paths. |
| Repository / external product scopes | No authorized repo provider in v1 manifest. |
| `manage:jira-project` or broad admin scopes | Not needed for issue-panel work. |

## External network (`permissions.external.fetch`)

| Domain | Feature | v1? |
| --- | --- | --- |
| *(none declared)* | AI provider (e.g. OpenRouter, #63) | No |

When v1 AI calls ship, add **only** the approved provider hostnames here. Do not use wildcards. Security review is required (`manifest.yml` is in `.github/CODEOWNERS`).

## Modules (not OAuth scopes, but permission surface)

| Module | Purpose | Security note |
| --- | --- | --- |
| `jira:issuePanel` | Panel UI on an issue | Renders custom UI; all sensitive reads go through resolvers. |
| `sql` (`engine: mysql`) | Forge SQL per install | Schema/migrations in `grill-lab/src/db/` (code-owner path). **Adding** the SQL module to the manifest triggers a major upgrade and admin consent. **Schema changes** after that ship in app code (often without manifest edits) and are applied on install, upgrade, and the hourly check (`grill-lab/src/db/handlers.js`). |
| `consumer` / `trigger` / `scheduledTrigger` | Run schema migrations on install, upgrade, and hourly check | No user data in queue payload beyond migration orchestration. |

## Enforcement expectations

1. **Jira:** Prefer `asUser()` so denied users do not receive issue content. Map failures to `unavailable` sources where appropriate (`jira-source.js`).
2. **Forge SQL:** Every query must scope by install/site and ownership fields from Forge context, not from client input alone (`docs/db/schema.md`).
3. **Manifest changes:** Any PR that edits `grill-lab/manifest.yml` requests review from `@Phoenix-Innovators/security` (SEC-07).

## Review checklist (before merge)

- [ ] Each new scope or domain has a row in this table (or a linked issue).
- [ ] No wildcard external domains.
- [ ] Read-only scopes used where write is not required.
- [ ] Panel still opens and core path works after install/upgrade (see Testing / Evidence on #87).

## Planned additions (not in manifest yet)

| Change | Ticket / trigger | Review |
| --- | --- | --- |
| OpenRouter (or chosen provider) in `external.fetch` | AI-12, SEC-02 | Security + manifest PR |
| Confluence read | v2 / BE-08 follow-on | Security + manifest PR |
| Repository provider domain | v2 | Security + manifest PR |