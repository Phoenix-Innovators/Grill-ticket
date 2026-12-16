# Grill Lab (Forge app)

A Forge app written in JavaScript that adds a **Grill Lab** panel to Jira issues. Right now it shows the Grill session screen with sample questions. No AI or session backend is connected yet.

See [developer.atlassian.com/platform/forge](https://developer.atlassian.com/platform/forge/) for Forge documentation and tutorials.

## Prerequisites
- Node.js and npm
- Forge CLI: `npm install -g @forge/cli`. See [Set up Forge](https://developer.atlassian.com/platform/forge/getting-started/).
- Contributor access to the **Grill Lab** app in the Atlassian developer console. Ask the app admin (Yodit) to add you using your Atlassian account email.
- Development Jira site: `one-atlas-ufiq.atlassian.net`. The shared `development` app is already installed there. To install it on another site, you need to be a site admin on that site.

## Setup
```
forge login
cd grill-lab
npm ci
forge lint
```
Log in with your own Atlassian API token. Never commit it.

## Use your own environment
Test in your own Forge development environment, so you don't overwrite anyone else's work. Name it after yourself; the commands below use `yourname`.

One-time setup, from the `grill-lab` folder:
```
export PANEL_TITLE="Grill Lab - yourname"
forge environments create -e yourname
forge deploy -e yourname
forge install -e yourname --product jira --site one-atlas-ufiq.atlassian.net
```
- If Forge already asked you to name a default development environment, you have one: use that name and skip `create`.
- The install warns that you're putting a development app on a production site. That's expected for testing.
- If the install is refused, ask the app admin (Yodit) for help.
- Always include `-e`, so you know which environment you're changing.

`PANEL_TITLE` puts your name in the ticket's app menu, so you can tell your panel from the shared one. The open panel's heading then shows your name twice ("Grill Lab - yourname - yourname") because Jira adds the environment name there. That's expected. Set it in the terminal before you deploy or tunnel to your own environment. Run `unset PANEL_TITLE` before deploying to `development`.

## Verify the panel
Open a Jira issue (for example PI-26) and open the **Grill Lab** panel. You should see **Clarify the work** and a **Start Grill session** button. Context Lab is hidden in v1.

## Test the Grill session with sample questions
The screen uses a mock backend that follows [backend-interfaces.md](../docs/backend-interfaces.md). Progress is saved only in your browser.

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

To use the real backend later, set `USE_MOCK` to `false` in `src/frontend/index.jsx`.

## Develop locally
- Frontend: `src/frontend/index.jsx`. The Grill session screen is in `src/frontend/grill-session/`, and Context Lab is in `src/frontend/context-lab/`.
- Sample questions, sample guidance and mock backends: `src/frontend/mock/`
- Backend (resolver functions): `src/resolvers/index.js`. See [Forge resolvers](https://developer.atlassian.com/platform/forge/runtime-reference/forge-resolver/).

Run a tunnel to send panel requests to your local code:
```
export PANEL_TITLE="Grill Lab - yourname"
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

## Verify the panel
Open a Jira issue (for example PI-26) and add **your** Grill Lab panel, not the shared one. You should see:
- `Hello world!`: the frontend loaded
- `Hello, world!`: the resolver replied. If the panel is stuck on `Loading...`, the resolver call failed.

While tunneling, your terminal also shows the request. If it doesn't, you're probably looking at a different environment.

## Test a pull request
```
gh pr checkout <number>
npm ci
forge lint
export PANEL_TITLE="Grill Lab - yourname"
forge deploy -e yourname
forge tunnel -e yourname
```
Check the panel, then press `Ctrl + C`.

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
The starter app doesn't need any environment variables. Never commit `.env`, `*.pem` or `*.key` files. The root `.gitignore` already blocks them.

## Troubleshooting
- **Panel stays blank or keeps loading:** check the browser console, then `forge logs`.
- **Permission error on deploy or tunnel:** you haven't been added as a contributor yet.
- **Panel shows an old version:** hard refresh with Cmd + Shift + R.
- **`npm audit` warnings:** these come from Forge's own dependencies and are tracked in SEC-08 (#87).

## Support
See [Get help](https://developer.atlassian.com/platform/forge/get-help/) for how to get help and give feedback.
