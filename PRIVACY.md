# Grill Lab privacy policy

Last updated: December 22, 2026

Grill Lab is a Jira app built by the Phoenix Innovators team for Atlassian Codegeist 2026. It is a hackathon project, not a commercial product. This page explains what the app stores, what it sends to AI providers, and how to reach us.

## What Grill Lab stores

Grill Lab runs on Atlassian Forge. Everything it stores is kept in Forge SQL, Atlassian's hosted storage for the app on your Jira site. We don't keep a copy anywhere else.

For each Grill session, it stores:
- your Atlassian account ID, the Jira site ID and the ticket key, so the session belongs to you and that ticket;
- the questions the AI asked, your answers, and the questions you skipped;
- the *Clear / Needs attention* status for each area of the ticket;
- the drafted acceptance criteria;
- records of the AI work it ran for you, including a copy of the ticket's title and description used for that work.

Sessions and results are private to the person who ran them. Every request checks your own Jira permissions.

## What is sent to AI providers

When you start a session, answer or skip a question, or finish, Grill Lab sends:
- the open ticket's title and description (up to 12,000 characters), read with your own Jira permissions;
- your answers and skipped questions in that session.

It never sends the ticket key, comments, attachments, other tickets, or other people's data.

These are sent to:
- **OpenRouter**, only to model providers that don't keep or collect request data (OpenRouter's `data_collection: deny` setting);
- **Cloudflare Workers AI**, used when OpenRouter is busy. Cloudflare doesn't use inputs to train models.

## Logs

App logs record only which provider answered, the HTTP status, and whether the AI work succeeded. They don't contain ticket text, your answers or AI replies.

## How long data is kept

Stored data stays in the app's Forge storage on your site until it is deleted. When the app is uninstalled, Atlassian handles the app's stored data under its Forge data rules. To have your data deleted sooner, contact us (below).

## Contact

Open an issue at https://github.com/Phoenix-Innovators/Grill-ticket/issues. Issues are public, so don't include personal details or ticket content there. Say what you need, and we'll follow up.
