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
3. **Answer**, **Skip**, **Revisit** or **Pause**. Progress is saved, so a reload brings you back to the same question.
4. **Finish** and **View results:** suggested acceptance criteria, plus the skipped and unresolved points as open questions.
5. Each area of the ticket (goal, behavior, dependencies, constraints, definition of done) shows as *Clear* or *Needs attention*.

### Try it
1. You need to be a **Jira site admin** to install. Open the install link above and pick your Jira site.
2. Open a Jira work item. Grill Lab appears as a panel on the work item (if not, use the work item's **Apps** button).
3. Click **Start** and answer the first question.

### How it's built
- **Forge app on Jira:** a UI Kit issue panel, Forge resolvers, Forge SQL for sessions, jobs and drafts, and a Forge queue for AI work.
- **Access:** every call checks the user's own Jira permissions (`asUser()`), and sessions and results are private to the person who ran them.
- **AI:** runs as a background job outside the resolver time limit. Each job runs once, a shared call limit (20 a minute, 50 a day) is checked first, timeouts are never retried blindly, and every reply is checked against a schema before it is saved. OpenRouter is the main provider, with Cloudflare Workers AI as a fallback.
- **Data safety (v1):** free external models only receive a fixed demo ticket, never your ticket's text, until Security approves sending real tickets ([SEC-02](docs/sec-02-data-protection.md)). That's why the AI's questions are about a sample "CSV export" ticket.

### Not in v1
- Editing and approving the criteria, and saving them to Jira.
- **Context Lab** (build guidance from approved criteria, team docs and code).
- Sending real ticket text to the AI (waiting on Security sign-off).

## For contributors

- **Team workflow, reference codes and which doc to use:** [CONTRIBUTING.md](CONTRIBUTING.md)
- **Set up, test and deploy the Forge app:** [grill-lab/README.md](grill-lab/README.md)
- **Product and design docs:** [`docs/`](docs/) (start with the [PRD](docs/prd.md) and [MVP plan](docs/mvp.md))
