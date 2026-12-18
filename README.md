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
  - Linked jobs and the AI consent recorded on them. If the talent refused a stage before, the panel says so before anyone allows it again, and asks for new written consent.
  - Client comments that ask for uses outside the current terms (TV, ads, worldwide, perpetual, AI training, AI voice), in English or Japanese.
  - Past jobs in the same space with the same media, with the agency's own median price per line.
  - How many open jobs the assignee already has.
- **Delivery check**: "Ready to deliver" only when the terms are recorded and refused AI consent has been re-confirmed.
- **Receipt**: recording the terms posts a summary comment on the work item, so the agreement is part of the job's history.

**In the work item sidebar (issue context)**: the delivery check and key terms, visible without opening the panel.

**Workflow validator**: add "Talk Isn't Cheap: usage terms recorded" to a transition (for example to Done). Jira then refuses the transition until the terms are recorded and any refused AI consent is re-confirmed, with a message that says why.

**Search in Jira (JQL)**: every job's terms are indexed, so they work in the normal Jira search, filters and dashboards:

```
voiceAiAllowed = yes
voiceConsentCheck = conflict
voiceStatus = granted AND voiceEnds <= "2027-03-31"
voiceTalent ~ "Mori" AND voiceMedia = tv
```

Fields: `voiceStatus`, `voiceTalent`, `voiceClient`, `voiceMedia`, `voiceTerritory`, `voiceTerm`, `voiceExclusive`, `voiceAiTraining`, `voiceAiGeneration`, `voiceAiUse`, `voiceAiAllowed`, `voiceConsentCheck`, `voiceTotal`, `voiceStarts`, `voiceEnds`.

**Expiry reminders**: every day the app posts a note on each job whose licence ends within 30 days or has ended, once per end date.

**Rovo agent, "Voice rights assistant"**: answers "Where is Aoi Mori's voice used, and did she allow any AI use?", "Which licences end in the next 60 days?" and "What terms were agreed on this work item?" from the recorded terms (on sites with Rovo).

**Rights ledger (Jira global page)**

- Every recorded job: talent, client, media, territory, end date, exclusivity, AI consent, total.
- Expiring soon (next 60 days, or already ended), with a button for administrators to post the reminders now.
- AI consent by talent and stage.
- Search in Jira: ready-made JQL searches.
- Rate card editor (Jira administrators only).
- Sample jobs (Jira administrators only): adds eight example jobs to a project.

The interface is in English and Japanese, with a switch on every screen.

## Setup

1. Install the app on a Jira Cloud site with the installation link. An organization admin must approve the install because the app reads Teamwork Graph.
2. Open **Apps → Talk Isn't Cheap: rights ledger**. To try everything quickly, open the **Sample jobs** tab, choose a project and click **Add sample jobs**. It creates eight jobs with links, client comments and recorded terms.
3. Check the **Rate card** tab. Example rates are filled in; replace them with your own.
4. Open a job, click the **Apps** button next to the title and choose **Talk Isn't Cheap: usage & AI consent**. In the sample data, open the "Skyline Tactics update 2.0" job to see the Teamwork Graph checks.
5. Optional, in a company-managed project: **Project settings → Workflows → Edit**, select the transition to Done, add the rule **Talk Isn't Cheap: usage terms recorded** under "Validate details", and update the workflow.

## Data and permissions

- Runs on Atlassian: there is no egress. Job records, the rate card and the language preference are stored in Forge Key-Value Storage.
- Teamwork Graph is read with curated queries from the browser, as the current user, so results are permission-filtered.
- The backend checks, as the current user, that they can see a work item before reading or changing anything stored about it. The ledger only lists jobs the viewer can see.

- The app writes only its own data into Jira: an issue property named `talkIsntCheap` (for JQL and the validator), its receipt and reminder comments, and, when an administrator asks, the sample jobs.

Scopes: `storage:app`, `read:jira-work`, `write:jira-work`, `read:jira-user`, `read:graph:issue:jira`, `read:graph:issue-comment:jira`, `read:graph:issue-status:jira`, `read:graph:project:jira`, `read:graph:user:atlassian`.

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
