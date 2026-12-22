# Grill Lab (Forge app)

A Forge app written in JavaScript that adds a **Grill Lab** panel to Jira issues. v1 shows the **Grill session** screen. Sessions, results and their jobs are saved in Forge SQL through the resolvers ([#165](https://github.com/Phoenix-Innovators/Grill-ticket/issues/165), [#118](https://github.com/Phoenix-Innovators/Grill-ticket/issues/118)). With `AI_ENABLED` on, the AI asks the questions and drafts the results. With `AI_REAL_TICKETS` also on, it uses the open ticket instead of the built-in sample ticket. With AI off, the questions and results are fixed sample text.

See [developer.atlassian.com/platform/forge](https://developer.atlassian.com/platform/forge/) for Forge documentation and tutorials.

## Prerequisites
- Node.js **24** and npm (matches [CI](https://github.com/Phoenix-Innovators/Grill-ticket/blob/main/.github/workflows/ci.yml))
- Forge CLI: `npm install -g @forge/cli`. See [Set up Forge](https://developer.atlassian.com/platform/forge/getting-started/). Keep the CLI reasonably current; older versions can disagree with `manifest.yml` rules.
- Contributor access to the **Grill Lab** app in the Atlassian developer console. Ask the app admin (Yodit) to add you using your Atlassian account email.
- Development Jira site: `one-atlas-ufiq.atlassian.net`. The shared `development` app is already installed there. To install it on another site, you need to be a site admin on that site.

## Setup
From the repository root:
```
forge login
cd grill-lab
npm ci
forge lint -e yourname
```
Log in with your own Atlassian API token. Never commit it. Always pass **`-e yourname`** for `forge lint`, `forge deploy`, `forge tunnel`, and `forge logs` so Forge does not prompt for a default environment.

### Local checks (no Jira required)
Run these before you open a pull request (there is no separate `build` or `type-check` script in this package):
```
npm run lint
npm test
forge lint -e yourname
```
The required GitHub **`check`** job runs `npm ci`, lint, tests, and critical `npm audit` (see [ci.yml](../.github/workflows/ci.yml)).
`npm ci` may print peer-dependency and `npm audit` warnings from Forge UI Kit dependencies. CI fails only on **critical** audit findings. Dependency updates are tracked in [SEC-05 #84](https://github.com/Phoenix-Innovators/Grill-ticket/issues/84).

## Use your own environment
Test in your own Forge development environment, so you don't overwrite anyone else's work. Name it after yourself; the commands below use `yourname`.

One-time setup, from the `grill-lab` folder:

**macOS / Linux**
```
export PANEL_TITLE="Grill Lab - yourname"
forge environments create -e yourname
forge deploy -e yourname
forge install -e yourname --product jira --site one-atlas-ufiq.atlassian.net
```

**Windows (PowerShell)**
```powershell
$env:PANEL_TITLE = "Grill Lab - yourname"
forge environments create -e yourname
forge deploy -e yourname
forge install -e yourname --product jira --site one-atlas-ufiq.atlassian.net
```
- If Forge already asked you to name a default development environment, you have one: use that name and skip `create`.
- The install warns that you're putting a development app on a production site. That's expected for testing.
- If the install is refused, ask the app admin (Yodit) for help.
- Always include `-e`, so you know which environment you're changing.

`PANEL_TITLE` puts your name in the ticket's app menu, so you can tell your panel from the shared one. The open panel's heading then shows your name twice ("Grill Lab - yourname - yourname") because Jira adds the environment name there. That's expected. Set it in the terminal before you deploy or tunnel to your own environment. Clear it before deploying to `development` (`unset PANEL_TITLE` on macOS/Linux, `Remove-Item Env:PANEL_TITLE` in PowerShell).

## Verify the panel
Open a Jira issue (for example PI-26) and open the **Grill Lab** panel. You should see **Clarify the work** and a **Start Grill session** button. Context Lab is hidden in v1.

## Test the Grill session
The screen calls the Forge resolvers, so your Grill session is saved in Forge SQL. Deploy to your own environment first (see above).

1. Open a test ticket you can edit, then open your panel and click **Start Grill session**.
2. Answer one question and skip one. Reload the page: the same question, answer and skip come back. Opening the ticket in another browser shows the same session.
3. Open the panel in two tabs. Answer in one tab, then answer in the other without reloading. The second tab says the session changed and saves nothing. **Load latest** shows the first tab's answer.
4. Click **Finish**. The session shows **Complete**, the results open, and both stay after a reload.
5. Sessions and results are private to the person who ran them. Someone without edit access sees "You need edit access" and none of your saved work.

### Try error states with the mock backend
To try the error states below without Forge, set `USE_MOCK` to `true` in `src/frontend/index.jsx`. Don't commit that change. The mock follows [backend-interfaces.md](../docs/backend-interfaces.md) and saves progress only in your browser.

v1 shows **Finish** (no question limit). **End session**, **Draft criteria now**, **Ask about this question**, and **Revisit** on answered questions are hidden. To bring those v2 controls back, set `SHOW_V2_GRILL_CONTROLS` to `true` in `src/frontend/index.jsx`. Don't commit that change.

To see an error, include one of these in an answer. Each happens once, so sending again (or finishing again) works.

| Type this in an answer | What happens |
| --- | --- |
| `#save-failed` | Nothing is saved and your text stays |
| `#conflict` | A newer version exists |
| `#ai-failed` | The answer is saved, but there is no next question |
| `#unconfirmed` | The answer is saved, but the AI result is unknown |
| `#limit` | Answer saves; clicking **Finish** once shows the daily AI limit message and keeps the session in progress |

**Finish** marks the session complete, opens results, and keeps that state after a reload.

Run the mock backend tests with `npm test`.

## Verify BE-08 Jira source access

The v1 `sources.check` resolver takes no input and uses the Forge resolver context to read the current Jira issue with `asUser()`. It requests the title, description, Jira status and update time. The reusable reader returns the shared BE-02 source record with `issueStatus` for the Jira workflow status and `version` for the update time when available. The source record limits plain-text descriptions to 12,000 characters. The added Jira scope is `read:jira-work`.

The December 9 v1 scope defers Confluence, repository reads, development links and Context Lab. [#8](https://github.com/Phoenix-Innovators/Grill-ticket/issues/8) still lists the original broader acceptance criteria. [#12](https://github.com/Phoenix-Innovators/Grill-ticket/issues/12) owns the session backend, and [#118](https://github.com/Phoenix-Innovators/Grill-ticket/issues/118) owns connecting the screen and collecting the end-to-end evidence moved from #101.

1. Obtain approval for a named personal Forge environment and Jira site, an authorized test account and a restricted test account, and a synthetic Jira issue. Give the restricted account access to the app and project while using Jira issue security to control its access to the fixture.
2. Deploy from an isolated copy with a temporary UI Kit button wired to `invoke('sources.check')`. Show only the error code or whether the returned title, description, status and version match the synthetic fixture. Keep the normal Grill screen on mocks in the PR. Use the personal environment commands above and have a site admin install it or approve the Jira scope on that personal installation.
3. Open the personal panel on the synthetic issue as the authorized user and verify the normalized fields. For the denied case, open the fixture as the other user before a Jira admin revokes that user's access. Leave the panel open and invoke again after revocation. Expect `ACCESS_DENIED` without source records. If Jira blocks the panel before the resolver can run, record Jira's denial and record separately that the resolver's denied response was only verified locally.
4. Record the commit, environment, allowed and denied outcomes, and sanitized evidence. Check browser and Forge logs for restricted content and have Security review the scope and error handling. Use the hosted personal installation for both test users.

## Test Context Lab with sample guidance
Context Lab is hidden in v1. To see it, set `SHOW_CONTEXT_LAB` to `true` in `src/frontend/index.jsx`. Don't commit that change.

Context Lab uses the same kind of mock backend and saves guidance only in your browser. Criteria approval isn't built yet, so guidance starts out provisional. To see other states, type one or more of these into **Follow up or ask for more detail** and click **Ask**. Each error happens once, so asking again works.

| Type this in a follow-up | What happens |
| --- | --- |
| `#approved` | Criteria count as approved v1, so the Provisional banner goes away |
| `#not-approved` | Criteria count as not approved again |
| `#partial` | One source is unavailable and one is incomplete |
| `#minimal` | Only one step and one check, with no example or sources |
| `#outdated` | The guidance is marked Outdated |
| `#unknown` | The guidance is marked Freshness unknown |
| `#hidden` | Access can't be confirmed, so saved guidance is hidden until Try again |
| `#ai-failed` | The AI fails and the earlier guidance stays |
| `#unconfirmed` | The AI result is unknown, with no automatic retry |
| `#limit` | The usage limit is reached |
| `#lost-check` | Checking on the AI fails like a dropped connection, and **Check again** finds the result |

Context Lab has no resolvers yet, so its guidance stays on the browser mock even when `USE_MOCK` is `false`.

## Develop locally
- Frontend: `src/frontend/index.jsx`. The Grill session screen is in `src/frontend/grill-session/`, and Context Lab is in `src/frontend/context-lab/`.
- Sample questions, sample guidance and mock backends: `src/frontend/mock/`
- Backend (resolver functions): `src/resolvers/index.js`. See [Forge resolvers](https://developer.atlassian.com/platform/forge/runtime-reference/forge-resolver/).

Run a tunnel to send panel requests to your local code (set `PANEL_TITLE` the same way as in setup):
```
forge tunnel -e yourname
```
Press `Ctrl + C` to stop. Stop the tunnel before you switch branches or reinstall packages.

Use `forge deploy -e yourname` when you want your changes to stay after the tunnel closes. If you change the permissions in `manifest.yml`, deploy and then run the install command again with `--upgrade`.

### When Forge asks for approval (major version upgrade)
Adding a permission or a module, such as the database, makes Forge treat the deploy as a major version upgrade. The first deploy then stops with `MAJOR_VERSION_RULE`. Nothing has been deployed yet. Approve it for your own environment, then upgrade the install:
```
forge deploy -e yourname --approve MAJOR_VERSION_RULE
forge install -e yourname --product jira --site one-atlas-ufiq.atlassian.net --upgrade
```
Say yes to the permission prompt. The upgrade also starts the database setup. About 1-2 minutes later, `forge logs -e yourname` should show `Schema migrations applied:`. Compare the listed names with the migration definitions in `src/db/migrations.js`. The hourly check should show `Schema migrations applied: none` when the schema is current. An unrecognized entry means the runner reported a name outside this deployment’s list. Check the deployed version before relying on that run.

While tunneling, the Forge CLI logs traffic when the panel **invokes a resolver**. Start, answer, skip, pause, Finish and the results all call resolvers. Context Lab guidance doesn't, because it is still a browser mock.

## Test a pull request
Check out the PR branch (`git fetch` and `git checkout <branch>`, or `gh pr checkout <number>` if you use GitHub CLI). From `grill-lab/`:
```
npm ci
npm run lint
npm test
forge lint -e yourname
```
Deploy and tunnel with your personal `-e yourname` and `PANEL_TITLE` as above. Check the panel on a Jira issue, then press `Ctrl + C`.

Required GitHub checks on the PR include **`check`** (install, lint, test, critical audit) and **`dependency-review`**.

## v1 release flow (December 2026)
1. Feature branch → open a PR targeting **`main`**.
2. Wait for required CI checks to pass; address review comments.
3. Merge to **`main`**.
4. Deploy to the shared Forge **`development`** environment by hand (below). Automated staging and production deploys are [#44](https://github.com/Phoenix-Innovators/Grill-ticket/issues/44) / [#45](https://github.com/Phoenix-Innovators/Grill-ticket/issues/45); environment inventory and secrets are [#42](https://github.com/Phoenix-Innovators/Grill-ticket/issues/42).

There is no **`staging`** branch in the repository yet, so the full staging → reviewed promotion → `main` → production path is not in use.

## Shared development environment
Proposed rules, to confirm with the app admin:
- Deploy only code that's merged to `main`.
- Tell the team before you deploy, because it replaces what's there.

```
git checkout main
git pull
npm ci
unset PANEL_TITLE
forge deploy -e development
forge install list
```
`forge install list` should show `development` on one-atlas-ufiq as **Up-to-date**.

If the deploy stops with `MAJOR_VERSION_RULE`, or the list shows **Outdated app**, see [When Forge asks for approval](#when-forge-asks-for-approval-major-version-upgrade). Use `-e development` in those commands. Tell the team first: the upgrade changes what everyone on the shared environment sees.

All environments installed on the site read the same real Jira data, so take care once the app can change anything.

## Logs
- Terminal: `forge logs -e yourname`
- Developer console: **Logs**, then set **Environment** to yours. Times are shown in UTC.

## Environment settings
- **`PANEL_TITLE`** (optional): set in the shell before deploy/tunnel to label a personal environment (see above). Declared in `manifest.yml` with default `Grill Lab`.
- **`AI_ENABLED`** (optional): `true` turns on the real AI for the Grill session. Anything else, or unset, keeps the fixed placeholder questions and criteria. `forge variables set -e yourname AI_ENABLED true`
- **`AI_REAL_TICKETS`** (optional): `true` sends the open ticket's title and description to the AI instead of the built-in sample ticket. Only works when `AI_ENABLED` is `true`.
- **AI provider keys** (needed when `AI_ENABLED` is `true`; always set with `--encrypt`):
  - `OPENROUTER_API_KEY`: main provider.
  - `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`: fallback when OpenRouter is busy. Without them, the fallback is skipped.

  Example: `forge variables set -e yourname --encrypt OPENROUTER_API_KEY` (you'll be prompted for the value). Variables apply after the next `forge deploy`. Handling rules are in [SEC-02](https://github.com/Phoenix-Innovators/Grill-ticket/blob/main/docs/sec-02-data-protection.md). Never commit values.

Never commit `.env`, `*.pem` or `*.key` files. The root `.gitignore` already blocks them.

Database schema is applied by migrations in `src/db/`; see [docs/db/schema.md](../docs/db/schema.md). A separate migration operations guide is [#3](https://github.com/Phoenix-Innovators/Grill-ticket/issues/3) (not written yet).

## Troubleshooting
- **Panel stays blank or keeps loading:** check the browser console, then `forge logs`.
- **Permission error on deploy or tunnel:** you haven't been added as a contributor yet.
- **Panel shows an old version:** hard refresh with Cmd + Shift + R.
- **`npm audit` warnings:** these come from Forge UI Kit dependencies; CI blocks only critical issues. Track updates via [SEC-05 #84](https://github.com/Phoenix-Innovators/Grill-ticket/issues/84).
- **`forge lint` reports `MAJOR_VERSION_RULE`:** the next deploy to that environment needs a scope or module approval. See [When Forge asks for approval](#when-forge-asks-for-approval-major-version-upgrade). Lint can still exit with 0 errors.

## Support
See [Get help](https://developer.atlassian.com/platform/forge/get-help/) for how to get help and give feedback.
