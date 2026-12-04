# Grill Lab (Forge app)

A Forge app written in JavaScript that adds a **Grill Lab** panel to Jira issues. Right now it's the Hello World starter: the panel shows `Hello world!` from the frontend and `Hello, world!` from the resolver.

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
forge lint
```
Log in with your own Atlassian API token. Never commit it.

## Deploy to development
```
forge deploy
forge install list
```
`forge install list` should show one-atlas-ufiq as **Up-to-date**.

Once the app is installed on a site, every new deploy shows up there automatically. Only run `forge install` when you're adding the app to a **new** site.

## Verify the panel
Open a Jira issue (for example PI-26) and open the **Grill Lab** panel. You should see:
- `Hello world!`: the frontend loaded
- `Hello, world!`: the resolver replied. If the panel is stuck on `Loading...`, the resolver call failed.

## Develop locally
- Frontend: `src/frontend/index.jsx`
- Backend (resolver functions): `src/resolvers/index.js`. See [Forge resolvers](https://developer.atlassian.com/platform/forge/runtime-reference/forge-resolver/).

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
The starter app doesn't need any environment variables. Never commit `.env`, `*.pem` or `*.key` files. The root `.gitignore` already blocks them.

## Troubleshooting
- **Panel stuck on `Loading...`:** check `forge logs`.
- **Permission error on deploy or tunnel:** you haven't been added as a contributor yet.
- **Panel shows an old version:** hard refresh with Cmd + Shift + R.
- **`npm audit` warnings:** these come from Forge's own dependencies and are tracked in SEC-08 (#87).

## Support
See [Get help](https://developer.atlassian.com/platform/forge/get-help/) for how to get help and give feedback.
