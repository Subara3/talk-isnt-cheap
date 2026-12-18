# Talk Isn't Cheap

A Jira app for voice talent agencies and small audio studios. It turns a voice request into usage terms, a fair quote and a record of AI consent, so a voice is never priced as if it were only a count of lines.

Built on Atlassian Forge for Codegeist 2026 (Apps for Specialized Industries).

## What it does

**On every job (Jira issue panel)**

- **Usage terms**: which media, for how long, in which territory, whether it is exclusive.
- **AI consent, stage by stage**: training a model on the voice, generating a synthetic voice, and using generated audio in a released work. Each stage is "Not asked yet", "Refuses" or "Allows (licensed)".
- **Ask the client**: lists the answers that are still missing and drafts the message to send.
- **Quote**: session fee + usage fee + AI licence fee from the agency's rate card, next to what a per-line-only price would have been.
- **Context from Teamwork Graph**:
  - Linked jobs and the AI consent recorded on them. If the talent refused a stage before, the panel says so before anyone allows it again.
  - Client comments that ask for uses outside the current terms (TV, ads, worldwide, perpetual, AI training, AI voice), in English or Japanese.
  - Past jobs in the same space with the same media, with the agency's own median price per line.
  - How many open jobs the assignee already has.

**Rights ledger (Jira global page)**

- Every recorded job: talent, client, media, territory, end date, exclusivity, AI consent, total.
- Expiring soon (next 60 days, or already expired).
- AI consent by talent and stage.
- Rate card editor (Jira administrators only).

The interface is in English and Japanese, with a switch on every screen.

## Setup

1. Install the app on a Jira Cloud site with the installation link. An organization admin must approve the install because the app reads Teamwork Graph.
2. Open **Apps → Talk Isn't Cheap: rights ledger** and check the **Rate card** tab. Example rates are filled in; replace them with your own.
3. Open any work item that is a voice job, click the **Apps** button next to the title and choose **Talk Isn't Cheap: usage & AI consent**.
4. Fill in the usage terms. When every question is answered, click **Record agreed terms**. The job then appears in the rights ledger.
5. To see the Teamwork Graph checks, link a new job to a recorded one (for example "relates to") and add a comment such as "Can we also use this in a TV spot?".

## Data and permissions

- Runs on Atlassian: there is no egress. Job records, the rate card and the language preference are stored in Forge Key-Value Storage.
- Teamwork Graph is read with curated queries from the browser, as the current user, so results are permission-filtered.
- The backend checks, as the current user, that they can see a work item before reading or changing anything stored about it. The ledger only lists jobs the viewer can see.

Scopes: `storage:app`, `read:jira-work`, `read:jira-user`, `read:graph:issue:jira`, `read:graph:issue-comment:jira`, `read:graph:issue-status:jira`, `read:graph:project:jira`, `read:graph:user:atlassian`.

## Development

```
npm install
npm test            # unit tests for pricing and consent rules
forge lint
forge deploy -e development
forge install --site <your-site>.atlassian.net --product jira -e development
```

The pricing and consent rules are plain functions in `src/frontend/main-ui-kit/lib/rights.js`, shared by the panel, the ledger and the backend.

## License

MIT. See [LICENSE](LICENSE).

Privacy: see [PRIVACY.md](PRIVACY.md).
