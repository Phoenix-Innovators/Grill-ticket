# Grill Lab (Forge app)

A Forge app written in JavaScript that adds a **Grill Lab** panel to Jira issues. The panel checks which Jira and Confluence sources the current user can read.

See [developer.atlassian.com/platform/forge](https://developer.atlassian.com/platform/forge/) for Forge documentation and tutorials.

## Prerequisites
- Node.js and npm
- Forge CLI: `npm install -g @forge/cli`. See [Set up Forge](https://developer.atlassian.com/platform/forge/getting-started/).
- Contributor access to the **Grill Lab** app in the Atlassian developer console. Ask the app admin (Yodit) to add you using your Atlassian account email.
- Development Jira site: `one-atlas-ufiq.atlassian.net`. The app is already installed there. To install it on another site, you need to be a site admin on that site.

## Setup
```
forge login
cd grill-lab
npm ci
npm run lint
npm test
forge lint
```
Log in with your own Atlassian API token. Never commit it.

## Deploy to development
```
forge deploy
forge install list
```
`forge install list` should show one-atlas-ufiq as **Up-to-date**.

Coordinate a test window before deploying BE-08 to the shared development environment. A site admin must approve the new scopes when upgrading the existing Jira installation and connect the app to Confluence on the same site and environment. Forge reports a major version upgrade for the scope changes. Atlassian documents that multi-app compatibility cannot be reversed while active installations remain. [Atlassian migration instructions](https://developer.atlassian.com/platform/forge/migrating-a-forge-app-to-support-multiple-atlassian-apps/).

## Verify source access for BE-08

Use the development site `one-atlas-ufiq.atlassian.net`. Obtain the key of a Jira fixture with a known GitHub PR or commit attached as a remote link and a restricted Jira fixture key. Choose one published Confluence fixture with safe test text that the allowed user can read and the restricted test user cannot. The restricted user needs access to the allowed Jira fixture. Share fixture references and expected permissions without sharing credentials.

1. During the approved test window, set `BE08_CONFLUENCE_PAGE_ID` in the shared Forge `development` environment to the agreed numeric page ID before deploying. After the deployment and installation upgrade, open **Grill Lab** as the allowed user and select **Check source access**. Verify the Jira summary, description, status and update time, and the Confluence title and page text.
2. On an issue with a known GitHub pull request or commit attached as a Jira remote link, verify the displayed count. Repeat on an issue without such links and verify zero. Compare with Jira’s Development panel separately and record metadata visible there that the app could not verify.
3. As the restricted user, run the same check on the allowed Jira issue. Verify the Confluence result is unavailable and contains no page title, content, or identifier. Verify the restricted user cannot open the restricted Jira issue. The local tests verify that denied and missing Jira API responses yield the same generic error and skip dependent reads.
4. Confirm the repository files section indicates no verified connection. Check the browser console and development app logs for restricted titles, identifiers, or content. Record the site, tested revision, account roles, and observed outcomes in the issue or PR. Use sanitized evidence and obtain Security review of scopes, restricted results and the distinction between Jira links and file access.

### Scopes and limitations

| Scope | Use |
| --- | --- |
| `read:jira-work` | Atlassian’s recommended classic read scope for the selected [Jira issue fields](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-issueidorkey-get) and the [Jira remote links](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-remote-links/) on that issue. |
| `read:page:confluence` | Read a single published page by ID using [Confluence REST API v2](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/#api-pages-id-get). |

The panel invokes the [`sources.check` resolver](../docs/backend-interfaces.md#open-and-sources) without a payload. The resolver takes the issue, account, and installation from Forge context and calls Jira and Confluence with `asUser()`. It returns the shared result envelope and a source list on success. If Jira access cannot be confirmed, it returns `ACCESS_DENIED` and skips the remaining reads. The preview extracts up to 12,000 characters of plain text per description or page body and omits rich media, macros and link attributes.

The development count covers GitHub PR and commit URLs recorded as Jira remote links, including links added manually. Jira’s Development panel integration remains unverified. Repository files report `not_connected` pending an authorized provider connection if the pilot needs files.

### Local evidence and remaining checks

All five local tests passed. They cover allowed reads, route validation, denied and missing sources, safe error mapping, and the separation of Jira link metadata from repository file access. ESLint, local Forge manifest validation and `git diff --check` also passed. The working tree is based on `39c65832eca7fb46621dafc6f76a496effbc0f39`, which matched fetched `origin/main` at verification.

Forge login, installation listing and environment listing succeeded for the shared app identified by the manifest. The development environment showed Jira version 2 as up to date on the target site. The installation list showed only Jira. `forge lint -e development` reached the shared environment and exited with `MAJOR_VERSION_RULE`, reporting zero errors, zero warnings and one approval for the scope changes.

BE-08 closes on live source reads, development-context coverage, restricted-user evidence and Security review. The shared environment still needs an approved upgrade and the agreed fixtures. The source-backed AI and save/reload proof is tracked in [#101](https://github.com/Phoenix-Innovators/Grill-ticket/issues/101).

## Develop locally
- Frontend: `src/frontend/index.jsx`
- Resolver and source adapters: `src/resolvers/index.js` and `src/resolvers/source-access.mjs`.

Run a tunnel to send panel requests to your local code:
```
forge tunnel
```
Open the panel in Jira. You'll see the request in your terminal. Press `Ctrl + C` to stop.
Only one tunnel can run in an environment at a time.

Use `forge deploy` when you want your code changes to stick. A tunnel only runs while it's open.

## Logs
- Terminal: `forge logs`
- Developer console: **Logs**, then set **Environment** to Development. Times are shown in UTC.

## Environment settings
`BE08_CONFLUENCE_PAGE_ID` configures the single approved Confluence fixture. With no page configured, the resolver reports the Confluence check as skipped. Never commit `.env`, `*.pem` or `*.key` files. The root `.gitignore` already blocks them.

## Troubleshooting
- **Permission error on deploy or tunnel:** you haven't been added as a contributor yet.
- **Panel shows an old version:** hard refresh with Cmd + Shift + R.
- **`npm audit` warnings:** these come from Forge's own dependencies and are tracked in SEC-08 (#87).

## Support
See [Get help](https://developer.atlassian.com/platform/forge/get-help/) for how to get help and give feedback.
