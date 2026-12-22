# Grill Lab

Grill Lab is a Jira app that turns an unclear ticket into clear acceptance criteria. It asks the questions a good reviewer would ask, one at a time, and drafts acceptance criteria from the answers, with anything still unsettled listed as open questions.

**Why it matters:** unclear tickets cause rework. Missing goals, unstated constraints and no definition of done often surface only mid-build, after time is already spent. Grill Lab brings those gaps out in Jira, before work starts.

## Codegeist 2026

- **Install link:** <INSTALL_LINK>
- **Demo video:** <VIDEO_LINK>
- **Category:** Apps for Software Teams

### What v1 does
1. Open any Jira work item and find the **Grill Lab** panel.
2. **Start** a Grill session. The AI asks one clarifying question at a time and explains why it's asking.
3. **Answer**, **Skip** or **Pause**, and **Revisit** a skipped question later. Progress is saved, so a reload brings you back to the same question.
4. **Finish** and **View results:** suggested acceptance criteria, plus the skipped and unresolved points as open questions. Then **Start a new session** to go again.
5. Each area of the ticket (goal, behavior, dependencies, constraints, definition of done) shows as *Clear* or *Needs attention*.

### Try it
1. You need to be a **Jira site admin** to install. Open the install link above and pick your Jira site.
2. Open a Jira work item. Grill Lab appears as a panel on the work item (if not, use the work item's **Apps** button).
3. Click **Start**. The AI asks about this ticket's title and description, so use a ticket that has both.
4. Each question can take up to a minute. Keep your answers consistent: if two answers disagree, the AI asks you to settle it.

If no question arrives after a minute, select **Finish**, then **Start a new session**.

### How it's built
- **Forge app on Jira:** a UI Kit issue panel, Forge resolvers, Forge SQL for sessions, jobs and drafts, and a Forge queue for AI work.
- **Access:** every call checks the user's own Jira permissions (`asUser()`), and sessions and results are private to the person who ran them.
- **AI:** runs as a background job outside the resolver time limit. Each job runs once, a shared call limit (20 a minute, 50 a day) is checked first, timeouts are never retried blindly, and every reply is checked against a schema before it is saved. OpenRouter is the main provider, with Cloudflare Workers AI as a fallback.
- **Data safety:** the AI receives only the open ticket's title and description (up to 12,000 characters), read with your own Jira permissions, plus your answers and skips. It never gets the ticket key, comments, attachments or other tickets. OpenRouter requests go only to providers that don't keep data, and Cloudflare Workers AI doesn't train on inputs.

### Not in v1
- Editing and approving the criteria, and saving them to Jira.
- **Context Lab** (build guidance from approved criteria, team docs and code).

## For contributors

- **Team workflow, reference codes and which doc to use:** [CONTRIBUTING.md](CONTRIBUTING.md)
- **Set up, test and deploy the Forge app:** [grill-lab/README.md](grill-lab/README.md)
- **Product and design docs:** [`docs/`](docs/) (start with the [PRD](docs/prd.md) and [MVP plan](docs/mvp.md))
