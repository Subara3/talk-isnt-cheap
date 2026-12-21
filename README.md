# Talk Isn't Cheap

A Jira app for voice talent agencies and small audio studios. It turns a voice request into usage terms, a fair quote and a record of AI consent, so a voice is never priced as if it were only a count of lines.

Built on Atlassian Forge for Codegeist 2026 (Apps for Specialized Industries).

- Demo video (under 5 minutes): https://youtu.be/txI7ltWtgjk
- Devpost: https://devpost.com/software/talk-isn-t-cheap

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
- **Where this recording went (Teamwork Graph, persisted Cypher queries)**: a recording rarely stays in the job it was made for. The client's marketing team opens a work item in its own space to boost the video as an ad; the localisation team links a second one to that, to make an AI-dubbed English version. Nobody comments on the voice job, so the agency never hears about it. The panel follows issue links from the job across every space the user can see, up to two links away, and shows:
  - each work item that reuses the recording, how it connects ("through NWM-1 to VA-10") and its status;
  - the uses it asks for that the terms do not cover, read from its summary and description. These go into the extra-use price;
  - the Atlassian teams linked to those spaces, so the agency knows whom to talk to;
  - the Confluence pages linked from the job or from that work: the campaign brief that plans the ad, the rollout plan for the AI-dubbed version. The briefs live in Confluence, the job lives in Jira, and Teamwork Graph connects them;
  - the people who opened or updated the job or that work. After the licence ends, one click mentions them all in a comment asking them to delete their copies (posted as the current user).
- **Extra use the client asks for**: usage usually goes out of scope in the comments, not in the contract ("can we also put it on YouTube?", "marketing wants to boost it", "our overseas branches want it", "could we fix the lines with an AI voice?"). The panel prices each requested use as an extra fee, leaves out AI uses the talent refused, and drafts the reply to the client. While the terms are a draft, one click adds the requested use to them.
- **The talent's standing AI policy**: each talent's own answer for each AI stage ("always refuses", "ask each time", "allows"). The panel shows it, fills unanswered AI questions from it, and treats a job that allows what the talent always refuses as a consent conflict.
- **Exclusivity clashes**: if another client holds an exclusive licence for this voice in the same media at the same time (or this job asks for exclusivity while another client already uses the voice there), the panel says so, and delivery is blocked until written clearance from that client is recorded.
- **Delivery check**: "Ready to deliver" only when the terms are recorded, refused AI consent has been re-confirmed, and no exclusive licence is broken.
- **Receipt**: recording the terms posts a summary comment on the work item, so the agreement is part of the job's history.
- **Licence confirmation**: the recorded terms as a ready-to-send licence confirmation, in English and in Japanese.
- **Licence page in Confluence**: one click publishes the same licence (English and Japanese, with the history of the terms) as a page in a Confluence team space you pick, and links it from the work item. Personal spaces are not offered. Publishing again updates the same page; it runs as you, so you need permission to add pages in that space.
- **After the licence ends**: a recording often stays online after its licence ends (a website, a video channel, a pinned post, an overseas branch's material). Once the end date passes, the job stays open until someone records that the client took the recording down, or reopens the terms for a renewal.

**On a Confluence page (macro)**: scripts, contracts and campaign briefs live in Confluence. Insert "Talk Isn't Cheap: usage rights" on the page and enter the job's work item key. The page shows what the recording is licensed for, until when, the AI consent and whether the job is ready to deliver. The terms are read live from the same records, and only for people who can open the work item in Jira.

**Renewals**: from 60 days before a licence ends (or after it ended, until someone records a take-down), the panel offers a renewal and drafts it for the client. A renewal licenses the same recording again, so it is priced without a new session fee. When the client's teams already use the recording outside the terms, a second, wider renewal covers those uses too, still without AI uses the talent refused. The daily reminder includes the renewal price, and the ledger shows what the renewals due are worth.

**Client licences (Confluence macro)**: insert "Talk Isn't Cheap: client licences" on a client's account page and enter the client name. The page lists every licence that client holds: talent, media, territory, end date and AI consent, read live and limited to the jobs the viewer can open in Jira.

**AI consent withdrawn**: when a talent's standing policy starts refusing an AI stage (for example training), every recorded job of that talent that still allows it gets an open withdrawal: a note on the job, an entry in the history and the JQL field `voiceWithdrawal = open`. The ledger lists the jobs right after the policy is saved. On each job the panel drafts the message for the client, can mention everyone who handled the recording (found through Teamwork Graph) to stop that use, and blocks delivery until someone confirms the client stopped it; the terms then refuse that stage.

**History of the terms**: every change to the terms and the AI consent is kept with who made it and when (draft saved, terms recorded, reopened, renewed, take-down confirmed, and each field that changed from what to what). Saves that change nothing are not listed. The panel shows it at the bottom.

**Jira Automation actions**: two steps you can add to any Automation rule. Both take a work item key (usually `{{issue.key}}`) and run with the permissions of the rule's connection.

- **Check voice usage rights** gives `{{fetchedVoiceRights.readyToDeliver}}`, `.status` (ready, noTerms, endedNotClosed, or why delivery is blocked), `.endDate`, `.daysLeft` and `.renewalFee`.
- **Draft voice licence renewal** gives `{{fetchedVoiceRenewal.due}}`, `.client`, `.fee`, `.currency`, `.startDate`, `.endDate` and `.message`, the same offer text as the panel, in English or Japanese.

Two rules that use them:

1. Delivery gate: trigger "Work item transitioned" to Delivered, then **Check voice usage rights**, then the condition `{{fetchedVoiceRights.readyToDeliver}}` equals `false`, then comment "Not ready to deliver: {{fetchedVoiceRights.status}}" and move the item back.
2. Weekly renewals: trigger "Scheduled", every Monday, with the JQL `voiceStatus = granted AND voiceEnds <= endOfDay("+60d") AND voiceAfterEnd = none`, then **Draft voice licence renewal**, then "Send email" to the account manager with `{{fetchedVoiceRenewal.message}}`.

**Dashboard gadget**: "Talk Isn't Cheap: voice licences" puts licences ending in 60 days, licences that ended with nobody confirming the take-down, and the value of renewals due on any Jira dashboard.

**In the work item sidebar (issue context)**: the delivery check and key terms, visible without opening the panel.

**Workflow validator**: add "Talk Isn't Cheap: usage terms recorded" to a transition (for example to Done). Jira then refuses the transition until the terms are recorded, any refused AI consent is re-confirmed and no other client's exclusive licence is broken, with a message that says why.

**Search in Jira (JQL)**: every job's terms are indexed, so they work in the normal Jira search, filters and dashboards:

```
voiceAiAllowed = yes
voiceConsentCheck = conflict
voiceStatus = granted AND voiceEnds <= "2027-03-31"
voiceTalent ~ "Mori" AND voiceMedia = tv
voiceExclusiveCheck = clash
voiceStatus = granted AND voiceEnds < startOfDay() AND voiceAfterEnd = none
```

Fields: `voiceStatus`, `voiceTalent`, `voiceClient`, `voiceMedia`, `voiceTerritory`, `voiceTerm`, `voiceExclusive`, `voiceAiTraining`, `voiceAiGeneration`, `voiceAiUse`, `voiceAiAllowed`, `voiceConsentCheck`, `voiceExclusiveCheck`, `voiceAfterEnd`, `voiceTotal`, `voiceStarts`, `voiceEnds`.

**Expiry reminders**: every day the app posts a note on each job whose licence ends within 30 days, and one more after it has ended if nobody has recorded the take-down or a renewal.

**Rights ledger (Jira global page)**

- Every recorded job: talent, client, media, territory, end date, exclusivity, AI consent, total.
- Expiring soon (next 60 days, or already ended), with what happened after the end date, and a button for administrators to post the reminders now.
- AI consent by talent and stage.
- By talent: every recorded licence of one voice, with how many are running, AI uses allowed and agreed fees, and a statement to send to the talent in English and Japanese (where the voice is used, until when, and what was agreed about AI).
- Search in Jira: ready-made JQL searches.
- Talent AI policies: each talent's standing answer for each AI stage, and optionally their own session fee and fee per line (administrators only). Blank fees use the agency rate card. Quotes, renewals, extra-use prices and the Automation renewal fee use the talent's fees; a recorded job keeps its agreed fee, and the panel shows both when today's rates give a different price.
- Rate card editor (Jira administrators only), in USD, EUR, GBP or JPY, with example fees for each currency. Past prices are only compared within the same currency.
- Sample jobs (Jira administrators only): adds ten example jobs and three talents' AI policies to a project.

The interface is in English and Japanese, with a switch on every screen.

## Setup

1. Install the app on a Jira Cloud site with the installation link. An organization admin must approve the install because the app reads Teamwork Graph.
   Install the app on both Jira and Confluence on the same site (Jira first; the app is one installation for both, so the Confluence macro reads the same records). Confluence is needed for the macros, the licence pages and the Confluence pages on the trail. On one of our test sites, Teamwork Graph queries from the app answered only after the app was also installed on Confluence; on a site created later they answered with Jira alone. The setup checklist checks this on your site. Free plans are enough. Whenever the graph does not answer, the panel reads the same context from Jira's issue links, comments and history instead.
2. Open **Apps → Talk Isn't Cheap: rights ledger**. To try everything quickly, open the **Sample jobs** tab, choose a project and click **Add sample jobs**. It creates ten jobs with links, client comments and recorded terms, and three talents' AI policies.
3. Check the **Rate card** tab. Example rates are filled in; replace them with your own.
4. Open a job, click the **Apps** button next to the title and choose **Talk Isn't Cheap: usage & AI consent**. In the sample data:
   - "Skyline Tactics update 2.0": the talent refused AI on the linked job, and the client asks for TV and an AI voice model.
   - "Northwind Foods staff onboarding video narration": an internal video that the client's comments grow into YouTube, a paid ad, overseas use and AI dubbing, with the extra fee.
   - "Seaside Mart winter sale TV ad": another client holds TV exclusivity for the same voice.
   - "Night Train podcast intro": the licence has ended and nobody has recorded the take-down.
   - To see "Where this recording went" across spaces, choose a second project as the **other team's space** when adding the samples: the client's marketing work that reuses the onboarding narration goes there.
5. To see Confluence pages on the trail, link a Confluence page (for example a campaign brief) to the client's marketing work item with **Link → Confluence page**. To show a job's terms on a page, insert the **Talk Isn't Cheap: usage rights** macro and enter the job's key.
6. To see the licences on a dashboard, open a Jira dashboard, choose **Add gadget** and add **Talk Isn't Cheap: voice licences**.
7. Optional: on a client's Confluence page, insert **Talk Isn't Cheap: client licences** and enter the client name (for example Northwind Foods).
8. Optional: in **Project settings → Automation**, create a rule and add **Check voice usage rights** or **Draft voice licence renewal** with `{{issue.key}}` (see the two rules above). The first time, Automation asks you to connect it to Talk Isn't Cheap.
9. Optional, in a company-managed project: **Project settings → Workflows → Edit**, select the transition to Done, add the rule **Talk Isn't Cheap: usage terms recorded** under "Validate details", and update the workflow.

## Data and permissions

- Runs on Atlassian: there is no egress. Job records, talents' AI policies, the rate card and the language preference are stored in Forge Key-Value Storage.
- Teamwork Graph connector (optional): when an admin connects it (Atlassian Administration → the site → Connected apps → Talk Isn't Cheap → Connections → Teamwork Graph connectors → Connect; Rovo must be on for the site), each recorded licence is written to Teamwork Graph as a document linked to its work item. Its permissions list only the person who recorded the terms and the assignee, and it carries no fees.
- Teamwork Graph is read from the browser, as the current user, so results are permission-filtered: curated queries, plus four persisted Cypher queries registered for this app. See [docs/teamwork-graph-queries.md](docs/teamwork-graph-queries.md).
- Exclusivity clashes are found over every record, so a clash blocks delivery even when the user cannot see the other client's work item; the panel then shows the clash without that work item's key or client.
- The backend checks, as the current user, that they can see a work item before reading or changing anything stored about it. The ledger only lists jobs the viewer can see.

- The app writes only its own data into Jira: an issue property named `talkIsntCheap` (for JQL and the validator), its receipt and reminder comments, and, when an administrator asks, the sample jobs.

Scopes: `storage:app`, `read:jira-work`, `write:jira-work`, `read:jira-user`, `read:graph:issue:jira`, `read:graph:issue-comment:jira`, `read:graph:issue-status:jira`, `read:graph:project:jira`, `read:graph:user:atlassian`, `read:graph:team:atlassian`, `read:graph:issue-remote-link:jira`, `read:space:confluence`, `read:page:confluence`, `write:page:confluence` (publish the licence page), `write:object:jira`, `read:object:jira`, `delete:object:jira` (the Teamwork Graph connector).

## Development

```
npm install
npm test            # unit tests: pricing, consent rules, and the Jira fallback
forge lint
forge deploy -e development
forge install --site <your-site>.atlassian.net --product jira -e development
# Confluence is optional and joins the same installation (manifest `compatibility`), so the macros read the same records.
forge install --site <your-site>.atlassian.net --product confluence -e development
```

The pricing and consent rules are plain functions in `src/frontend/main-ui-kit/lib/rights.js` and `lib/extras.js`, shared by the panel, the ledger and the backend.

## License

MIT. See [LICENSE](LICENSE).

Privacy: see [PRIVACY.md](PRIVACY.md).
