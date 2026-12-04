# Grill Lab user flows

Draft · UX-01 ([#39](https://github.com/Phoenix-Innovators/Grill-ticket/issues/39)) · Product rules come from the [PRD](prd.md). Builds on the team's UX/UI research.

**How to read this:** diamonds are checks, boxes are screens or actions. The clarification conversation in Grill My Ticket is called a **Grill session**.

**Assumptions to confirm**

- The panel has two tabs, Grill My Ticket and Context Lab (open gap G13).
- Questions are guided, one at a time, with a follow-up box tied to the current question. There is no separate open chat.
- Users can reach the panel on the ticket. See [Open questions](#open-questions).

## 1. Open the panel

```mermaid
flowchart TD
    A["Open Grill Lab on a ticket"] --> B{"Can we confirm ticket access?"}
    B -- No --> C["Hide saved work. Offer retry or access help"]
    B -- Yes --> D{"Saved work for this ticket?"}
    D -- Yes --> E["Show saved work and its status. Offer Resume"]
    D -- No --> F["Show Start Grill session"]
    E --> G["Choose either tab"]
    F --> G
```

1. Access is checked before anything saved is shown.
2. No AI runs until the user clicks.

## 2. Grill My Ticket

```mermaid
flowchart TD
    A["User starts or resumes a Grill session"] --> B["Read sources the user may access. Show checked, unavailable, incomplete"]
    B --> C{"AI result OK?"}
    C -- No --> X["See flow 6"]
    C -- Yes --> Q["One question card"]
    Q -- Answer --> N{"More worth asking?"}
    Q -- "Follow-up" --> F["AI explains or adjusts"]
    F --> Q
    Q -- Skip --> S["Add to Skipped list. Stays unresolved"]
    S --> N
    N -- Yes --> Q
    N -- No --> O["Offer to draft criteria"]
    Q -- Revisit --> R["Pick an earlier or skipped question"]
    R --> Q
    Q -- Pause --> P["Save progress. Resume returns here"]
    Q -- "Draft now" --> D["Criteria review, flow 3"]
    O --> D
    Q -- "End session" --> E["Keep saved work"]
```

1. There is no fixed number of questions.
2. Progress shows counts, such as "2 answered · 1 skipped", never a percentage or "3 of 5".
3. A "Clear / Needs attention" list covers goal, behavior, dependencies, constraints and definition of done.
4. Skipping does not count as answering.
5. Starting or continuing a Grill session needs edit access to the ticket. View-only access may be added later.

## 3. Review and approve criteria

```mermaid
flowchart TD
    A["Private draft"] --> B["Add, edit or remove criteria. Open decisions listed separately"]
    B --> C{"Can this user edit the ticket?"}
    C -- No --> D["Approve disabled, with reason. Draft stays private"]
    C -- Yes --> E["Confirm step shows the exact text and open decisions viewers will see"]
    E -- Cancel --> B
    E -- Confirm --> F{"Server checks: still allowed? No newer version?"}
    F -- "Not allowed" --> D
    F -- "Newer version" --> G["Keep my edits and compare"]
    G --> B
    F -- OK --> H{"Saved?"}
    H -- No --> I["Keep draft and last approval. Show error"]
    I --> B
    H -- Yes --> J["Approved version N. History kept"]
    J -- "Edit again" --> B
```

1. Nothing is shared until a person confirms. The AI cannot approve.
2. Success is shown only after the server confirms the save.
3. Approving again creates a new version with a comparison and marks guidance Outdated.
4. Repeating the same submission returns the first result and creates no duplicate.
5. Viewers see approved criteria read-only.

## 4. Context Lab

```mermaid
flowchart TD
    A["Open Context Lab tab"] --> B["User clicks Get guidance"]
    B --> C["Read permitted sources"]
    C --> D{"AI result OK?"}
    D -- No --> X["See flow 6"]
    D -- Yes --> E{"Criteria approved?"}
    E -- No --> F["Show banner: guidance is provisional"]
    E -- Yes --> G["Show guidance"]
    F --> G
    G --> H["Follow up, ask for more detail, or request a fresh review"]
    H --> C
```

Results appear in this order:

1. Provisional banner, if criteria are not approved
2. Suggested steps
3. Code example with a copy button
4. Evidence and sources
5. Ways to verify

Each statement is marked **Fact** (with a source), **Conclusion**, **Proposal**, **Assumption** or **Unknown**.

## 5. Move between the two

```mermaid
flowchart LR
    G["Grill My Ticket"] <-- "Tabs, any time" --> C["Context Lab"]
    G -- "After approval: Open Context Lab" --> C
```

1. Each tab keeps its place.
2. Tab labels can show a short status, such as "Draft ready".
3. Neither function requires the other first.

## 6. Problems and old guidance

```mermaid
flowchart TD
    A["Something goes wrong"] --> B{"What happened?"}
    B -- "A source is missing" --> C["Continue with what we have. Label it partial"]
    B -- "Sources conflict" --> D["Show the conflict. Ask what the user wants"]
    B -- "AI failed or output rejected" --> E["Keep the user's work. Offer a safe next step"]
    B -- "AI timed out" --> F["Say the result is unconfirmed. No automatic retry"]
    B -- "Access denied or unknown" --> G["Hide private content"]
```

```mermaid
flowchart TD
    A["Reopen saved guidance"] --> B{"Access confirmed?"}
    B -- No --> H["Hidden"]
    B -- Yes --> C{"Could we check the sources?"}
    C -- No --> U["Freshness unknown"]
    C -- Yes --> D{"Criteria or sources changed?"}
    D -- Yes --> O["Outdated. Offer a fresh review"]
    D -- No --> K["Current"]
```

## Status labels

Always an icon plus text, never color alone.

| Area | Labels |
| --- | --- |
| Criteria | Draft (private), Approved vN |
| Guidance | Current, Outdated, Freshness unknown, Hidden |
| Evidence | Verified, Unavailable, Incomplete |

## Accessibility

- Everything works by keyboard, with visible focus.
- Progress and errors are announced to screen readers without moving focus.
- Entered text survives errors and retries.
- Layouts are tested at the narrow panel width.

## What each screen needs (proposed, not yet agreed)

| Screen | Backend | AI | Storage |
| --- | --- | --- | --- |
| Open panel | Access check, saved-work lookup | Nothing | Saved work and its status |
| Question card | Source coverage, submit answer or skip | Question, follow-up reply, clarity list | Answers, skips, position |
| Criteria review | Edit access, version check, save | Draft criteria and open decisions | Private draft, approved versions, history |
| Context Lab | Permitted sources, freshness check | Steps, examples, labeled statements, citations | Private guidance, source versions |
| Errors | Error type, safe next action | Output that passed validation | Last good work and approval |

## Open questions

- **Viewer access:** Atlassian's [issue panel documentation](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-issue-panel/) says the button that adds a panel appears only to users who can edit the issue. Frontend needs to test how viewers see approved criteria.
- **Layout:** G13 (tabs and results layout).
