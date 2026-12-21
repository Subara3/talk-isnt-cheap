/**
 * Issue panel: shown on every work item that is a voice job.
 *
 * The person handling the request fills in how the voice will be used. The
 * panel then:
 *   1. lists what still has to be asked, with a ready-to-send message,
 *   2. prices the job as session fee + usage fee + AI licence fee,
 *   3. pulls context from Teamwork Graph: linked jobs whose AI consent must be
 *      respected, client comments that ask for unlicensed uses, the agency's
 *      own past prices for similar jobs, and how many open jobs the assignee already has.
 * It also:
 *   - prices any extra use the client asks for after the terms were agreed,
 *   - applies the talent's standing AI policy,
 *   - finds exclusive licences of other clients this job would break,
 *   - after the licence ends, asks to confirm the take-down or a renewal,
 *   - writes a licence confirmation to send to the client.
 * When everything is answered the terms can be recorded in the rights ledger.
 * A delivery check at the top shows whether the job may be delivered; the
 * same rule runs as a Jira workflow validator when an admin adds it.
 */
import React, { useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Checkbox,
  DatePicker,
  DynamicTable,
  Em,
  Heading,
  Inline,
  Label,
  Link,
  List,
  ListItem,
  Lozenge,
  RadioGroup,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Strong,
  Text,
  TextArea,
  Textfield,
  User,
  useProductContext,
  useTranslation,
  xcss,
} from '@forge/react';
import { invoke, requestJira } from '@forge/bridge';
import {
  AI_STAGES,
  MEDIA,
  TERMS,
  TERRITORIES,
  emptyRequest,
  missingFields,
  quote,
  termWarnings,
  uncoveredSignals,
  consentConflicts,
  similarJobs,
} from './lib/rights';
import {
  linkedWorkItems,
  jiraIssueLinks,
  mergeNodes,
  jobComments,
  spaceWorkItems,
  talentWorkItems,
  numericIssueId,
  voiceTrail,
  handlersOf,
  teamsOfSpace,
  documentsOf,
  groupDocuments,
  spaceKeyOf,
} from './lib/twg';
import { jiraComments, jiraTrail, jiraHandlers, jiraSpaceItems, jiraRemoteLinks } from './lib/jira-fallback';
import { deliveryBlocker } from './lib/property';
import {
  extraUse,
  policyFor,
  policyConflicts,
  applyPolicy,
  takedownState,
  renewalOffer,
  renewalLetter,
  exclusivityClashes,
  licenceText,
  historyOf,
  cardFor,
} from './lib/extras';
import { LocaleRoot, fmt, formatMoney, missingKey, valueOf } from './lib/ui';

const sectionStyle = xcss({ paddingBlock: 'space.100' });

/** Text of a work item description, which may come as Atlassian Document Format JSON. */
function plainText(description) {
  if (!description) return '';
  const s = String(description);
  if (!s.trim().startsWith('{')) return s;
  try {
    const out = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (typeof n.text === 'string') out.push(n.text);
      (n.content || []).forEach(walk);
    };
    walk(JSON.parse(s));
    return out.join(' ');
  } catch {
    return s;
  }
}

/**
 * Everything Teamwork Graph tells us about this job.
 * Each part is loaded independently so one failing query does not hide the rest.
 */
/** Open work items assigned to a user, from Jira search (same shape as graph nodes). */
async function openAssignedByJql(accountId) {
  const res = await requestJira('/rest/api/3/search/jql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql: `assignee = "${accountId.replace(/"/g, '')}" AND resolution = Unresolved`, fields: ['summary'], maxResults: 100 }),
  });
  if (!res.ok) return [];
  const body = await res.json();
  return (body.issues || []).map((i) => ({ key: i.key, resolvedAt: null }));
}

function useGraphContext(context, talentId) {
  const [graph, setGraph] = useState({ loading: true, errors: [] });

  useEffect(() => {
    if (!context) return;
    const cloudId = context.cloudId;
    const issueId = context.extension.issue.id;
    const projectId = context.extension.project?.id;
    let cancelled = false;

    const siteUrl = context.siteUrl;
    const issueKeyNow = context.extension.issue.key;
    const errors = [];
    // Parts that came from Jira's REST API because Teamwork Graph failed.
    const fromJira = new Set();
    const safe = (p, label) =>
      p.catch((e) => {
        errors.push(`${label}: ${e.message}`);
        return [];
      });
    // Ask Teamwork Graph first; if it fails, read the same facts from Jira.
    const graphOrJira = (graphCall, jiraCall, label) =>
      graphCall().catch(() =>
        jiraCall().then(
          (r) => {
            fromJira.add(label);
            return r;
          },
          (e) => {
            errors.push(`${label}: ${e.message}`);
            return [];
          }
        )
      );

    (async () => {
      const [graphLinked, jiraLinked, comments, space, talentItems, trail] = await Promise.all([
        // Jira's own issue links are always merged in, so a graph failure here needs no message.
        linkedWorkItems(cloudId, issueId).catch(() => {
          fromJira.add('linked');
          return [];
        }),
        safe(jiraIssueLinks(cloudId, issueId, siteUrl), 'issue links'),
        graphOrJira(() => jobComments(cloudId, issueId), () => jiraComments(issueId, siteUrl, issueKeyNow), 'comments'),
        projectId
          ? graphOrJira(() => spaceWorkItems(cloudId, projectId), () => jiraSpaceItems(cloudId, siteUrl, projectId), 'space')
          : Promise.resolve([]),
        // Fall back to a JQL count if the graph cannot return the assignee's work items.
        talentId ? talentWorkItems(talentId).catch(() => openAssignedByJql(talentId)) : Promise.resolve([]),
        graphOrJira(() => voiceTrail(cloudId, issueId), () => jiraTrail(cloudId, issueId, siteUrl), 'trail'),
      ]);

      // Who handled the recording: people who opened or updated the job or
      // the work that uses it. And the teams linked to the other spaces.
      const ownSpace = spaceKeyOf(context.extension.issue.key);
      const otherSpaces = [...new Set(trail.map((t) => spaceKeyOf(t.node.key)))].filter((k) => k && k !== ownSpace);
      const trailItems = [{ id: issueId, key: issueKeyNow }, ...trail.map((t) => ({ id: numericIssueId(t.node), key: t.node.key }))];
      const [handlers, teamLists, documents] = await Promise.all([
        graphOrJira(
          () => handlersOf(cloudId, [issueId, ...trail.map((t) => numericIssueId(t.node))]),
          () => jiraHandlers([{ id: issueId, key: issueKeyNow }, ...trail.map((t) => ({ id: numericIssueId(t.node), key: t.node.key }))]),
          'handlers'
        ),
        Promise.all(
          otherSpaces.map(async (key) => {
            const res = await requestJira(`/rest/api/3/project/${encodeURIComponent(key)}`);
            if (!res.ok) return { key, teams: [] };
            const project = await res.json();
            // Teams exist only in Teamwork Graph; without it the line just says no team was found.
            return { key, name: project.name, teams: await teamsOfSpace(cloudId, project.id).catch(() => []) };
          })
        ),
        // Confluence pages and web links on the job and on every work item that uses the recording.
        graphOrJira(
          () => documentsOf(cloudId, trailItems.map((x) => x.id)),
          async () => groupDocuments(await jiraRemoteLinks(trailItems)),
          'documents'
        ),
      ]);

      const linked = mergeNodes(graphLinked, jiraLinked);

      // The graph tells us which work items are related; our own records
      // (stored in Forge) tell us what terms were agreed on them.
      const ids = [...new Set([...linked, ...space].map(numericIssueId).filter(Boolean))];
      const jobs = ids.length ? await invoke('getJobsByIssueIds', { issueIds: ids }) : [];
      const byId = Object.fromEntries(jobs.map((j) => [String(j.issueId), j]));
      const linkedIds = new Set(linked.map(numericIssueId));

      if (!cancelled) {
        setGraph({
          loading: false,
          errors,
          fromJira: [...fromJira],
          linked: linked.map((n) => ({ node: n, job: byId[numericIssueId(n)] || null })),
          linkedGrants: jobs.filter((j) => linkedIds.has(String(j.issueId)) && j.status === 'granted'),
          pastGrants: jobs.filter((j) => j.status === 'granted'),
          comments,
          trail,
          handlers,
          spaces: teamLists,
          documents,
          openTalentJobs: talentItems.filter((n) => !n.resolvedAt).length,
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [context, talentId]);

  return graph;
}

function Panel({ languageButton }) {
  const { ready, t, locale } = useTranslation();
  const context = useProductContext();

  const [job, setJob] = useState(null);
  const [rateCard, setRateCard] = useState(null);
  const [request, setRequest] = useState(emptyRequest());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null); // { appearance, text }
  const [assignee, setAssignee] = useState(null); // live from Jira
  const [policies, setPolicies] = useState([]); // talents' standing AI policies
  const [grants, setGrants] = useState([]); // recorded jobs the user can see
  const [checks, setChecks] = useState(null); // saved checks, as the validator sees them
  const [asked, setAsked] = useState(false); // handlers asked to delete their copies
  const [spaces, setSpaces] = useState(null); // Confluence spaces for the licence page
  const [spaceKey, setSpaceKey] = useState(null);
  const [published, setPublished] = useState(null); // last publish result

  // Load the stored job (if any), the rate card, policies and recorded jobs.
  const load = () =>
    invoke('getJob')
      .then((d) => {
        setJob(d.job);
        setAssignee(d.assignee || null);
        setRateCard(d.rateCard);
        setPolicies(d.policies || []);
        setGrants(d.grants || []);
        setChecks(d.checks || null);
        if (d.job?.request) setRequest({ ...emptyRequest(), ...d.job.request });
      })
      .catch((e) => setMessage({ appearance: 'error', text: e.message }))
      .finally(() => setLoading(false));

  useEffect(() => {
    load();
  }, []);

  const graph = useGraphContext(context, assignee?.accountId || job?.talentId || null);

  // Everything below is derived from the form, so it updates as the user types.
  const missing = useMemo(() => missingFields(request), [request]);
  // The talent's own session fee and fee per line, when their policy sets them.
  const card = useMemo(() => cardFor(rateCard, policies, request.talent), [rateCard, policies, request.talent]);
  const q = useMemo(() => (card ? quote(request, card) : null), [request, card]);
  const warnings = useMemo(() => termWarnings(request), [request]);
  const commentSignals = useMemo(() => uncoveredSignals(request, graph.comments), [request, graph.comments]);
  // The same scan over the work that uses this recording in other spaces.
  const trailSignals = useMemo(
    () =>
      (graph.trail || []).flatMap((t) =>
        uncoveredSignals(request, [
          { content: `${t.node.summary || ''}. ${plainText(t.node.description)}`, webUrl: t.node.webUrl },
        ]).map((s) => ({ ...s, key: t.node.key }))
      ),
    [request, graph.trail]
  );
  const signals = useMemo(() => [...commentSignals, ...trailSignals], [commentSignals, trailSignals]);
  // Work that uses the recording and is not finished yet.
  const openTrail = useMemo(() => (graph.trail || []).filter((x) => !x.node.resolvedAt), [graph.trail]);
  const otherHandlers = useMemo(
    () => (graph.handlers || []).filter((p) => p.accountId !== context?.accountId),
    [graph.handlers, context]
  );
  const issueKey = context?.extension?.issue?.key;
  const policy = useMemo(() => policyFor(request, policies), [request, policies]);
  // Refusals on linked jobs and in the talent's standing policy.
  const conflicts = useMemo(
    () => [
      ...consentConflicts({ ...request, talentId: job?.talentId }, graph.linkedGrants),
      ...policyConflicts(request, policy),
    ],
    [request, job, graph.linkedGrants, policy]
  );
  const clashes = useMemo(() => exclusivityClashes(request, grants, issueKey), [request, grants, issueKey]);
  const history = useMemo(
    () => similarJobs(request, graph.pastGrants, issueKey, rateCard?.currency),
    [request, graph.pastGrants, issueKey, rateCard]
  );
  // AI stages this talent refused somewhere: they cannot be sold as extra use.
  const refusedStages = useMemo(() => {
    const out = new Set(AI_STAGES.filter((s) => policy?.ai?.[s] === 'deny'));
    for (const g of graph.linkedGrants || []) {
      if ((g.request?.talent || '').trim().toLowerCase() !== (request.talent || '').trim().toLowerCase()) continue;
      for (const s of AI_STAGES) if (g.request?.ai?.[s] === 'deny') out.add(s);
    }
    return [...out];
  }, [policy, graph.linkedGrants, request.talent]);
  const extra = useMemo(
    () => (card ? extraUse(request, signals, card, refusedStages) : null),
    [request, signals, card, refusedStages]
  );

  if (!ready || loading || !context) return <Spinner />;

  const granted = job?.status === 'granted';
  // The saved checks come from the backend, which sees every record: the
  // same values the workflow validator reads.
  const blocker = deliveryBlocker(job, checks?.check || 'ok', checks?.exCheck || 'ok');
  const today = new Date().toISOString().slice(0, 10);
  const afterEnd = takedownState(job, today);
  // Records saved before the history existed still show when they were recorded.
  const termHistory = job ? historyOf(job) : [];
  const money = (n) => formatMoney(n, q?.currency || 'USD', locale);
  const set = (field) => (e) => setRequest((r) => ({ ...r, [field]: valueOf(e) }));
  const setAi = (stage) => (e) => setRequest((r) => ({ ...r, ai: { ...r.ai, [stage]: valueOf(e) } }));

  const save = async (grant) => {
    setSaving(true);
    setMessage(null);
    try {
      const saved = await invoke('saveJob', { request, grant });
      setJob(saved);
      setChecks((c) => ({ ...(c || {}), check: saved.consentCheck, exCheck: saved.exclusiveCheck }));
      setMessage({ appearance: 'success', text: t(grant ? 'action.granted' : 'action.saved') });
    } catch (e) {
      setMessage({ appearance: 'error', text: e.message });
    } finally {
      setSaving(false);
    }
  };

  const reopen = async (renewal = false) => {
    setSaving(true);
    try {
      await invoke('reopenJob', { renewal });
      await load();
    } finally {
      setSaving(false);
    }
  };

  // J. The talent withdrew an AI consent these terms allow.
  const withdrawal = job?.withdrawal?.state === 'open' ? job.withdrawal : null;
  const withdrawnList = withdrawal ? withdrawal.stages.map((s) => t(`aiShort.${s}`)).join(', ') : '';
  // Full stage names, for use inside a sentence ("withdrew consent to training an AI model...").
  const withdrawnText = withdrawal ? withdrawal.stages.map((s) => lowerFirst(t(`ai.${s}`))).join(', ') : '';
  const withdrawalMessage = withdrawal
    ? [
        fmt(t('withdrawal.messageOpening'), { client: job.request?.client || '' }).trim(),
        '',
        fmt(t('withdrawal.messageBody'), { talent: job.request?.talent || '', stages: withdrawnText }),
        '',
        t('withdrawal.messageAsk'),
      ].join('\n')
    : '';
  const loadSpaces = async () => {
    try {
      const r = await invoke('listLicenceSpaces');
      setSpaces(r);
      const keep = job?.licencePage?.spaceKey;
      setSpaceKey(keep && r.spaces?.some((x) => x.key === keep) ? keep : r.spaces?.[0]?.key || null);
    } catch (e) {
      setSpaces({ available: false });
    }
  };

  const publishLicence = async () => {
    setSaving(true);
    try {
      const r = await invoke('publishLicencePage', { spaceKey });
      setPublished(r);
      await load();
    } catch (e) {
      setMessage({ appearance: 'error', text: e.message });
    } finally {
      setSaving(false);
    }
  };

  const confirmWithdrawal = async () => {
    setSaving(true);
    try {
      await invoke('confirmWithdrawal');
      await load();
    } catch (e) {
      setMessage({ appearance: 'error', text: e.message });
    } finally {
      setSaving(false);
    }
  };

  const confirmTakedown = async () => {
    setSaving(true);
    try {
      await invoke('confirmTakedown');
      await load();
    } catch (e) {
      setMessage({ appearance: 'error', text: e.message });
    } finally {
      setSaving(false);
    }
  };

  // Ask everyone who handled the recording to delete their copies.
  // The note is posted as the current user, so the mentions are theirs.
  const askHandlers = async (textKey = 'trail.askText', values = {}) => {
    setSaving(true);
    try {
      const people = (graph.handlers || []).filter((p) => p.accountId !== context?.accountId);
      await invoke('askHandlers', {
        accountIds: people.map((p) => p.accountId),
        text: fmt(t(textKey), {
          date: job?.endDate || '',
          work: [issueKey, ...openTrail.map((x) => x.node.key)].join(', '),
          ...values,
        }),
      });
      setAsked(true);
    } catch (e) {
      setMessage({ appearance: 'error', text: e.message });
    } finally {
      setSaving(false);
    }
  };

  // C2. Renewal: offered before the licence runs out, priced without a new session.
  const renewal = granted && card ? renewalOffer(job, card, today, signals, refusedStages) : null;
  const renewalMessage =
    renewal &&
    renewalLetter(
      job,
      renewal,
      (k, v) => fmt(t(k), v),
      (a) => formatMoney(a, renewal.currency, locale),
    );

  // Put the extra use the client asked for into the (draft) terms.
  const addExtraToTerms = () => setRequest((r) => ({ ...r, ...extra.expanded, talent: r.talent, client: r.client }));
  const extraMessage =
    extra &&
    [
      fmt(t('extra.messageOpening'), { client: request.client || '' }).trim(),
      '',
      ...extra.changes.map((c) => `- ${t(`signal.${c}`)}`),
      '',
      fmt(t('extra.messagePrice'), { extra: formatMoney(extra.extra, extra.currency, locale), total: formatMoney(extra.expandedTotal, extra.currency, locale) }),
      ...(extra.refused.length
        ? ['', fmt(t('extra.messageRefused'), { stages: extra.refused.map((s) => t(`aiShort.${s}`)).join(', ') })]
        : []),
      '',
      t('extra.messageClosing'),
    ].join('\n');

  // Option lists, translated.
  const mediaOptions = MEDIA.map((m) => ({ label: t(`media.${m}`), value: m }));
  const termOptions = TERMS.map((m) => ({ label: t(`term.${m}`), value: m }));
  const territoryOptions = TERRITORIES.map((m) => ({ label: t(`territory.${m}`), value: m }));
  const aiOptions = ['deny', 'allow', 'unset'].map((v) => ({ label: t(`ai.${v}`), value: v }));
  const yesNo = [
    { label: t('yesno.yes'), value: 'yes' },
    { label: t('yesno.no'), value: 'no' },
  ];

  const clientMessage = [
    t('missing.messageOpening'),
    '',
    // Choosing the talent is the agency's decision, so it is not asked of the client.
    ...missing.filter((f) => f !== 'talent').map((f) => `- ${t(`missing.${missingKey(f)}`)}`),
    '',
    t('missing.messageClosing'),
  ].join('\n');

  const perLineNow = q && Number(request.lines) > 0 ? q.total / Number(request.lines) : null;

  return (
    <Stack space="space.200">
      {/* Header */}
      <Inline spread="space-between" alignBlock="center">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={granted ? 'success' : 'default'}>{t(granted ? 'status.granted' : 'status.draft')}</Lozenge>
          <Text>
            {t('field.talent')}: <Strong>{request.talent || '—'}</Strong>
          </Text>
        </Inline>
        {languageButton(locale, t('app.switchLanguage'))}
      </Inline>

      {message && <SectionMessage appearance={message.appearance}>{<Text>{message.text}</Text>}</SectionMessage>}

      {/* Delivery check: the same rule as the workflow validator. */}
      {/* Not shown once the licence has ended: the take-down section below says what to do. */}
      {!graph.loading &&
        afterEnd !== 'open' &&
        afterEnd !== 'removed' &&
        (blocker ? (
          <SectionMessage appearance="warning" title={t('delivery.blockedTitle')}>
            <Text>{t(`delivery.${blocker}`)}</Text>
          </SectionMessage>
        ) : (
          <SectionMessage appearance="success" title={t('delivery.readyTitle')}>
            <Text>{t('delivery.ready')}</Text>
          </SectionMessage>
        ))}

      {/* J. The talent withdrew an AI consent */}
      {withdrawal && (
        <SectionMessage appearance="error" title={fmt(t('withdrawal.title'), { stages: withdrawnList })}>
          <Text>
            {fmt(t('withdrawal.body'), {
              talent: job.request?.talent || '',
              stages: withdrawnText,
              date: (withdrawal.at || '').slice(0, 10),
            })}
          </Text>
          {openTrail.length > 0 && (
            <Text>
              {fmt(t('withdrawal.trail'), { work: openTrail.map((x) => `${x.node.key} (${x.node.status?.name || ''})`).join(', ') })}
            </Text>
          )}
          <Label labelFor="withdrawal-message">{t('withdrawal.messageLabel')}</Label>
          <TextArea id="withdrawal-message" value={withdrawalMessage} isReadOnly resize="auto" minimumRows={7} />
          <ButtonGroup>
            {otherHandlers.length > 0 &&
              (asked ? (
                <Text>{t('trail.askDone')}</Text>
              ) : (
                <Button onClick={() => askHandlers('withdrawal.askText', { stages: withdrawnText })} isDisabled={saving}>
                  {fmt(t('withdrawal.ask'), { count: otherHandlers.length })}
                </Button>
              ))}
            <Button appearance="primary" onClick={confirmWithdrawal} isDisabled={saving}>
              {t('withdrawal.confirm')}
            </Button>
          </ButtonGroup>
        </SectionMessage>
      )}
      {job?.withdrawal?.state === 'done' && (
        <SectionMessage appearance="success" title={t('withdrawal.doneTitle')}>
          <Text>
            {fmt(t('withdrawal.doneBody'), {
              stages: job.withdrawal.stages.map((s) => lowerFirst(t(`ai.${s}`))).join(', '),
              date: (job.withdrawal.doneAt || '').slice(0, 10),
            })}
          </Text>
        </SectionMessage>
      )}

      {/* C. After the licence ended */}
      {afterEnd === 'open' && (
        <SectionMessage appearance="error" title={fmt(t('takedown.title'), { date: job.endDate })}>
          <Text>{t('takedown.body')}</Text>
          {openTrail.length > 0 && (
            <Text>
              {fmt(t('trail.stillUsed'), { work: openTrail.map((x) => `${x.node.key} (${x.node.status?.name || ''})`).join(', ') })}
            </Text>
          )}
          {otherHandlers.length > 0 &&
            (asked ? (
              <Text>{t('trail.askDone')}</Text>
            ) : (
              <Button onClick={() => askHandlers()} isDisabled={saving}>
                {fmt(t('trail.ask'), { count: otherHandlers.length })}
              </Button>
            ))}
          <ButtonGroup>
            <Button appearance="primary" onClick={confirmTakedown} isDisabled={saving}>
              {t('takedown.removed')}
            </Button>
            <Button onClick={() => reopen(true)} isDisabled={saving}>
              {t('takedown.renew')}
            </Button>
          </ButtonGroup>
        </SectionMessage>
      )}
      {renewal && !graph.loading && (
        <SectionMessage
          appearance="information"
          title={
            renewal.days >= 0
              ? fmt(t('renewal.titleEnds'), { days: renewal.days })
              : fmt(t('renewal.titleEnded'), { date: job.endDate })
          }
        >
          <Text>{t('renewal.body')}</Text>
          <DynamicTable
            rows={[
              ['asIs', renewal.fee],
              ...(renewal.wider ? [['wider', renewal.wider.fee]] : []),
            ].map(([k, v]) => ({
              key: k,
              cells: [
                { key: 'l', content: t(`renewal.${k}`) },
                { key: 'p', content: `${renewal.startDate} – ${renewal.endDate || '—'}` },
                { key: 'v', content: <Strong>{money(v)}</Strong> },
              ],
            }))}
          />
          <Label labelFor="renewal-message">{t('renewal.messageLabel')}</Label>
          <TextArea id="renewal-message" value={renewalMessage} isReadOnly resize="auto" minimumRows={12} />
          <Button onClick={() => reopen(true)} isDisabled={saving}>
            {t('takedown.renew')}
          </Button>
        </SectionMessage>
      )}
      {afterEnd === 'removed' && (
        <SectionMessage appearance="success" title={t('takedown.removedTitle')}>
          <Text>{fmt(t('takedown.removedBody'), { date: (job.afterEnd?.at || '').slice(0, 10) })}</Text>
        </SectionMessage>
      )}

      {/* 1. Usage terms */}
      <Box xcss={sectionStyle}>
        {/* Text fields are uncontrolled (defaultValue): UI Kit text fields lose
            keystrokes when their value is fed back on every change. */}
        <Heading size="small">{t('field.usageHeading')}</Heading>
        <Stack space="space.100">
          <Label labelFor="talent">{t('field.talent')}</Label>
          <Textfield id="talent" defaultValue={request.talent} onChange={set('talent')} isDisabled={granted} />

          <Label labelFor="client">{t('field.client')}</Label>
          <Textfield id="client" defaultValue={request.client} onChange={set('client')} isDisabled={granted} />

          <Label labelFor="lines">{t('field.lines')}</Label>
          <Textfield id="lines" type="number" defaultValue={String(request.lines || '')} onChange={set('lines')} isDisabled={granted} />

          <Label labelFor="media">{t('field.media')}</Label>
          <Select
            id="media"
            isMulti
            options={mediaOptions}
            value={mediaOptions.filter((o) => request.media.includes(o.value))}
            onChange={(opts) => setRequest((r) => ({ ...r, media: (opts || []).map((o) => o.value) }))}
            isDisabled={granted}
          />

          <Label labelFor="term">{t('field.term')}</Label>
          <Select
            id="term"
            options={termOptions}
            value={termOptions.find((o) => o.value === request.termMonths) || null}
            onChange={(o) => setRequest((r) => ({ ...r, termMonths: o ? o.value : null }))}
            isDisabled={granted}
          />

          <Label labelFor="start">{t('field.start')}</Label>
          <DatePicker id="start" value={request.startDate || undefined} onChange={set('startDate')} isDisabled={granted} placeholder={t('field.startPlaceholder')} />

          <Label labelFor="territory">{t('field.territory')}</Label>
          <Select
            id="territory"
            options={territoryOptions}
            value={territoryOptions.find((o) => o.value === request.territory) || null}
            onChange={(o) => setRequest((r) => ({ ...r, territory: o ? o.value : null }))}
            isDisabled={granted}
          />

          <Label labelFor="exclusive">{t('field.exclusive')}</Label>
          <RadioGroup
            name="exclusive"
            options={yesNo}
            value={request.exclusive === null ? undefined : request.exclusive ? 'yes' : 'no'}
            onChange={(e) => setRequest((r) => ({ ...r, exclusive: valueOf(e) === 'yes' }))}
            isDisabled={granted}
          />

          <Heading size="xsmall">{t('field.aiHeading')}</Heading>
          <Text>{t('field.aiHelp')}</Text>
          {AI_STAGES.map((stage) => (
            <Stack key={stage} space="space.050">
              <Label labelFor={`ai-${stage}`}>{t(`ai.${stage}`)}</Label>
              <RadioGroup
                name={`ai-${stage}`}
                options={aiOptions}
                value={request.ai[stage]}
                onChange={setAi(stage)}
                isDisabled={granted}
              />
            </Stack>
          ))}

          {/* B. The talent's standing AI policy */}
          {policy && (
            <SectionMessage appearance="information" title={fmt(t('policy.panelTitle'), { name: policy.name })}>
              <Inline space="space.050">
                {AI_STAGES.map((s) => (
                  <Lozenge key={s} appearance={policy.ai[s] === 'deny' ? 'removed' : policy.ai[s] === 'allow' ? 'moved' : 'default'}>
                    {`${t(`aiShort.${s}`)}: ${t(`policy.${policy.ai[s]}`)}`}
                  </Lozenge>
                ))}
              </Inline>
              {policy.note && <Text>{policy.note}</Text>}
              {!granted && AI_STAGES.some((s) => request.ai[s] === 'unset' && policy.ai[s] !== 'ask') && (
                <Button onClick={() => setRequest((r) => applyPolicy(r, policy))}>{t('policy.apply')}</Button>
              )}
            </SectionMessage>
          )}

          {/* D. Exclusive licences held by another client */}
          {clashes.length > 0 && (
            <SectionMessage
              appearance={request.exclusiveCleared ? 'success' : 'error'}
              title={t(request.exclusiveCleared ? 'exclusive.clearedTitle' : 'exclusive.title')}
            >
              <List type="unordered">
                {clashes.map((c, i) => (
                  <ListItem key={`${c.issueKey}-${i}`}>
                    {fmt(t(c.theirs ? 'exclusive.theirs' : 'exclusive.mine'), {
                      key: c.issueKey || t('exclusive.hidden'),
                      client: c.client || '—',
                      media: c.media.map((m) => t(`media.${m}`)).join(', '),
                      ends: c.endDate || t('ledger.perpetual'),
                    })}
                  </ListItem>
                ))}
              </List>
              <Checkbox
                name="exclusiveCleared"
                label={t('exclusive.cleared')}
                isChecked={request.exclusiveCleared === true}
                onChange={() => setRequest((r) => ({ ...r, exclusiveCleared: !r.exclusiveCleared }))}
                isDisabled={granted}
              />
            </SectionMessage>
          )}

          {conflicts.length > 0 && (
            <Checkbox
              name="reconsent"
              label={t('field.reconsent')}
              isChecked={request.reconsent === true}
              onChange={() => setRequest((r) => ({ ...r, reconsent: !r.reconsent }))}
              isDisabled={granted}
            />
          )}

          <ButtonGroup>
            {granted ? (
              <Button onClick={() => reopen(false)} isDisabled={saving}>
                {t('action.reopen')}
              </Button>
            ) : (
              <>
                <Button onClick={() => save(false)} isDisabled={saving}>
                  {t('action.save')}
                </Button>
                <Button appearance="primary" onClick={() => save(true)} isDisabled={saving || missing.length > 0}>
                  {t('action.grant')}
                </Button>
              </>
            )}
          </ButtonGroup>
        </Stack>
      </Box>

      {/* 2. What to ask the client */}
      {missing.length > 0 && (
        <SectionMessage appearance="warning" title={t('missing.title')}>
          <Text>{t('missing.intro')}</Text>
          <List type="unordered">
            {missing.map((f) => (
              <ListItem key={f}>{t(`missing.${missingKey(f)}`)}</ListItem>
            ))}
          </List>
          <Label labelFor="client-message">{t('missing.messageLabel')}</Label>
          <TextArea id="client-message" value={clientMessage} isReadOnly resize="auto" minimumRows={8} />
        </SectionMessage>
      )}

      {/* 3. Term warnings */}
      {warnings.length > 0 && (
        <SectionMessage appearance="warning" title={t('warning.title')}>
          <List type="unordered">
            {warnings.map((w) => (
              <ListItem key={w}>{t(`warning.${w}`)}</ListItem>
            ))}
          </List>
        </SectionMessage>
      )}

      {/* A. Extra use the client asked for */}
      {extra && !graph.loading && (
        <SectionMessage appearance="warning" title={fmt(t('extra.title'), { extra: money(extra.extra) })}>
          <Text>{t(granted ? 'extra.bodyGranted' : 'extra.body')}</Text>
          <DynamicTable
            rows={[
              ['current', extra.current],
              ['expanded', extra.expandedTotal],
              ['extra', extra.extra],
            ].map(([k, v]) => ({
              key: k,
              cells: [
                { key: 'l', content: k === 'extra' ? <Strong>{t(`extra.${k}`)}</Strong> : t(`extra.${k}`) },
                { key: 'v', content: k === 'extra' ? <Strong>{money(v)}</Strong> : money(v) },
              ],
            }))}
          />
          {extra.refused.length > 0 && (
            <Text>{fmt(t('extra.refused'), { stages: extra.refused.map((s) => t(`aiShort.${s}`)).join(', ') })}</Text>
          )}
          <Label labelFor="extra-message">{t('extra.messageLabel')}</Label>
          <TextArea id="extra-message" value={extraMessage} isReadOnly resize="auto" minimumRows={10} />
          {granted ? (
            <Button onClick={() => reopen(false)} isDisabled={saving}>
              {t('action.reopen')}
            </Button>
          ) : (
            <Button onClick={addExtraToTerms}>{t('extra.apply')}</Button>
          )}
        </SectionMessage>
      )}

      {/* E. Licence confirmation for the client */}
      {granted && (
        <Box xcss={sectionStyle}>
          <Heading size="small">{t('licence.title')}</Heading>
          <Text>{t('licence.intro')}</Text>
          <Label labelFor="licence-en">{t('licence.english')}</Label>
          <TextArea id="licence-en" value={licenceText(job, 'en', (n, c) => formatMoney(n, c, 'en-US'))} isReadOnly resize="auto" minimumRows={18} />
          <Label labelFor="licence-ja">{t('licence.japanese')}</Label>
          <TextArea id="licence-ja" value={licenceText(job, 'ja', (n, c) => formatMoney(n, c, 'ja-JP'))} isReadOnly resize="auto" minimumRows={18} />
          <Heading size="xsmall">{t('licence.page.title')}</Heading>
          <Text>{t('licence.page.intro')}</Text>
          {job.licencePage && (
            <Text>
              {t('licence.page.current')}{' '}
              <Link href={job.licencePage.url} openNewTab>
                {job.licencePage.title}
              </Link>{' '}
              ({job.licencePage.spaceKey}, {(job.licencePage.at || '').slice(0, 10)})
            </Text>
          )}
          {published && (
            <SectionMessage appearance="success" title={t(published.updated ? 'licence.page.updated' : 'licence.page.created')}>
              <Text>
                <Link href={published.url} openNewTab>
                  {published.title}
                </Link>
              </Text>
              <Text>{t('licence.page.linked')}</Text>
            </SectionMessage>
          )}
          {!spaces ? (
            <Button onClick={loadSpaces}>{t('licence.page.choose')}</Button>
          ) : !spaces.available ? (
            <Text>{t('licence.page.noConfluence')}</Text>
          ) : spaces.spaces.length === 0 ? (
            <Text>{t('licence.page.noSpaces')}</Text>
          ) : (
            <Inline space="space.100" alignBlock="center">
              <Box xcss={{ width: '260px' }}>
                <Select
                  inputId="licence-space"
                  aria-label={t('licence.page.space')}
                  options={spaces.spaces.map((x) => ({ label: `${x.name} (${x.key})`, value: x.key }))}
                  value={spaces.spaces.filter((x) => x.key === spaceKey).map((x) => ({ label: `${x.name} (${x.key})`, value: x.key }))[0]}
                  onChange={(o) => setSpaceKey(o?.value || null)}
                />
              </Box>
              <Button appearance="primary" onClick={publishLicence} isDisabled={saving || !spaceKey}>
                {t(job.licencePage?.spaceKey === spaceKey ? 'licence.page.update' : 'licence.page.publish')}
              </Button>
            </Inline>
          )}
        </Box>
      )}

      {/* 4. Quote */}
      {q && (
        <Box xcss={sectionStyle}>
          <Heading size="small">{t('quote.title')}</Heading>
          {!q.complete && <Text>{t('quote.incomplete')}</Text>}
          {card?.talentRate && (
            <Text>{fmt(t('rates.inQuote'), { name: card.talentRate, session: money(card.sessionBase), line: money(card.perLine) })}</Text>
          )}
          {granted && job.quote && Math.abs((job.quote.total || 0) - q.total) >= 0.01 && (
            <SectionMessage appearance="information">
              <Text>{fmt(t('rates.agreedDiffers'), { agreed: formatMoney(job.quote.total, job.quote.currency, locale), now: money(q.total) })}</Text>
            </SectionMessage>
          )}
          <DynamicTable
            rows={[
              ['session', q.session],
              ['usage', q.usage],
              ['ai', q.ai],
              ['total', q.total],
            ].map(([k, v]) => ({
              key: k,
              cells: [
                { key: 'l', content: k === 'total' ? <Strong>{t(`quote.${k}`)}</Strong> : t(`quote.${k}`) },
                { key: 'v', content: k === 'total' ? <Strong>{money(v)}</Strong> : money(v) },
              ],
            }))}
          />
          {q.total > q.flatPrice && Number(request.lines) > 0 && (
            <SectionMessage appearance="information" title={fmt(t('quote.flatTitle'), { flat: money(q.flatPrice) })}>
              <Text>{fmt(t('quote.flatBody'), { gap: money(q.total - q.flatPrice) })}</Text>
            </SectionMessage>
          )}
          <Heading size="xsmall">{t('quote.historyTitle')}</Heading>
          {graph.loading ? (
            <Spinner size="small" />
          ) : history.medianPerLine === null ? (
            <Text>{t('quote.historyNone')}</Text>
          ) : (
            <Stack space="space.100">
              <Text>
                {fmt(t('quote.historyBody'), {
                  median: money(history.medianPerLine),
                  count: history.matches.length,
                  current: perLineNow === null ? '—' : money(perLineNow),
                })}
              </Text>
              <DynamicTable
                head={{
                  cells: [
                    { key: 'job', content: t('quote.job') },
                    { key: 'media', content: t('ledger.media') },
                    { key: 'total', content: t('quote.total') },
                    { key: 'pl', content: t('quote.perLine') },
                  ],
                }}
                rows={history.matches.slice(0, 5).map((g) => ({
                  key: g.issueKey,
                  cells: [
                    { key: 'job', content: g.issueKey },
                    { key: 'media', content: g.request.media.map((m) => t(`media.${m}`)).join(', ') },
                    { key: 'total', content: money(g.quote.total) },
                    { key: 'pl', content: money(g.quote.total / g.request.lines) },
                  ],
                }))}
              />
            </Stack>
          )}
        </Box>
      )}

      {/* 5. Teamwork Graph context */}
      <Box xcss={sectionStyle}>
        <Heading size="small">{t('graph.title')}</Heading>
        {graph.loading ? (
          <Spinner size="small" />
        ) : (
          <Stack space="space.150">
            {/* One message per linked job, listing every stage the talent refused there. */}
            {[...new Set(conflicts.map((c) => c.issueKey || 'policy'))].map((key) => (
              <SectionMessage
                key={key}
                appearance={request.reconsent ? 'success' : 'error'}
                title={t(request.reconsent ? 'graph.reconfirmedTitle' : key === 'policy' ? 'policy.conflictTitle' : 'graph.conflictTitle')}
              >
                <Text>
                  {fmt(t(key === 'policy' ? 'policy.conflictBody' : 'graph.conflictBody'), {
                    key,
                    name: policy?.name || request.talent,
                    stage: conflicts
                      .filter((c) => (c.issueKey || 'policy') === key)
                      .map((c) => t(`aiShort.${c.stage}`))
                      .join(', '),
                  })}
                </Text>
              </SectionMessage>
            ))}

            {commentSignals.length > 0 && (
              <SectionMessage appearance="warning" title={t('graph.signalsTitle')}>
                <Text>{t('graph.signalsBody')}</Text>
                <List type="unordered">
                  {commentSignals.map((s, i) => (
                    <ListItem key={`${s.signal}-${i}`}>
                      <Strong>{t(`signal.${s.signal}`)}</Strong>: {s.excerpt}{' '}
                      {s.webUrl && <Link href={s.webUrl}>{t('graph.openComment')}</Link>}
                    </ListItem>
                  ))}
                </List>
              </SectionMessage>
            )}

            {/* Where the recording went: work in any space that reaches this job through links. */}
            <Heading size="xsmall">{t('trail.title')}</Heading>
            <Text>{t((graph.fromJira || []).includes('trail') ? 'trail.introJira' : 'trail.intro')}</Text>
            {graph.trail && graph.trail.length ? (
              <DynamicTable
                head={{
                  cells: [
                    { key: 'work', content: t('trail.work') },
                    { key: 'space', content: t('trail.space') },
                    { key: 'path', content: t('trail.path') },
                    { key: 'status', content: t('trail.status') },
                    { key: 'uses', content: t('trail.uses') },
                  ],
                }}
                rows={graph.trail.map((x) => {
                  const found = trailSignals.filter((s) => s.key === x.node.key);
                  return {
                    key: x.node.key,
                    cells: [
                      { key: 'work', content: <Text><Link href={x.node.webUrl || '#'}>{x.node.key}</Link> {x.node.summary}</Text> },
                      { key: 'space', content: spaceKeyOf(x.node.key) },
                      { key: 'path', content: x.via ? fmt(t('trail.viaTwo'), { via: x.via.key, job: issueKey }) : fmt(t('trail.viaOne'), { job: issueKey }) },
                      { key: 'status', content: <Lozenge appearance={x.node.resolvedAt ? 'success' : 'inprogress'}>{x.node.status?.name || ''}</Lozenge> },
                      {
                        key: 'uses',
                        content: found.length ? (
                          <Inline space="space.050" shouldWrap>
                            {[...new Set(found.map((s) => s.signal))].map((sig) => (
                              <Lozenge key={sig} appearance="removed">{t(`signal.${sig}`)}</Lozenge>
                            ))}
                          </Inline>
                        ) : (
                          <Lozenge appearance="success">{t('trail.withinTerms')}</Lozenge>
                        ),
                      },
                    ],
                  };
                })}
              />
            ) : (
              <Text>{t('trail.none')}</Text>
            )}
            {trailSignals.length > 0 && (
              <SectionMessage appearance="warning" title={t('trail.outsideTitle')}>
                <Text>{t('trail.outsideBody')}</Text>
                <List type="unordered">
                  {trailSignals.map((s, i) => (
                    <ListItem key={`${s.key}-${s.signal}-${i}`}>
                      <Strong>{s.key}</Strong> — {t(`signal.${s.signal}`)}: {s.excerpt}
                    </ListItem>
                  ))}
                </List>
              </SectionMessage>
            )}
            {(graph.spaces || []).length > 0 && (
              <Stack space="space.050">
                <Strong>{t('trail.teamsTitle')}</Strong>
                {graph.spaces.map((sp) => (
                  <Text key={sp.key}>
                    {`${sp.name || sp.key} (${sp.key}): `}
                    {sp.teams.length
                      ? sp.teams.map((tm, i) => (
                          <React.Fragment key={tm.id}>
                            {i > 0 && ', '}
                            {tm.profileUrl ? (
                              <Link href={tm.profileUrl}>{tm.displayName}</Link>
                            ) : tm.teamId ? (
                              <Link href={`${context.siteUrl}/people/team/${tm.teamId}`}>{t('trail.openTeam')}</Link>
                            ) : (
                              tm.displayName
                            )}
                          </React.Fragment>
                        ))
                      : t('trail.noTeam')}
                  </Text>
                ))}
              </Stack>
            )}
            <Stack space="space.050">
              <Strong>{t('trail.docsTitle')}</Strong>
              {(graph.documents || []).length ? (
                <List type="unordered">
                  {graph.documents.map((d) => (
                    <ListItem key={d.url}>
                      <Link href={d.url}>{d.title}</Link>
                      {` — ${d.confluence ? t('trail.docConfluence') : t('trail.docWeb')}, ${fmt(t('trail.docFrom'), { keys: d.keys.join(', ') })}`}
                    </ListItem>
                  ))}
                </List>
              ) : (
                <Text>{t('trail.docsNone')}</Text>
              )}
            </Stack>
            <Stack space="space.050">
              <Strong>{t('trail.peopleTitle')}</Strong>
              {(graph.handlers || []).length ? (
                <Text>
                  {graph.handlers
                    .map((p) => `${p.accountId === context?.accountId ? t('trail.you') : p.name || p.accountId} (${p.keys.join(', ')})`)
                    .join(' · ')}
                </Text>
              ) : (
                <Text>{t('trail.peopleNone')}</Text>
              )}
            </Stack>

            {assignee?.displayName && (
              <Text>
                <Strong>{t('graph.workloadTitle')}: </Strong>
                {fmt(t('graph.workloadBody'), { name: assignee.displayName, count: graph.openTalentJobs ?? 0 })}
              </Text>
            )}

            <Heading size="xsmall">{t('graph.linkedTitle')}</Heading>
            {graph.linked && graph.linked.length ? (
              <List type="unordered">
                {graph.linked.map(({ node, job: lj }) => (
                  <ListItem key={node.id}>
                    <Link href={node.webUrl || '#'}>{node.key}</Link> {node.summary}{' '}
                    {lj?.status === 'granted' ? (
                      <Inline space="space.050">
                        {AI_STAGES.map((s) => (
                          <Lozenge key={s} appearance={lj.request.ai[s] === 'allow' ? 'moved' : lj.request.ai[s] === 'deny' ? 'removed' : 'default'}>
                            {`${t(`aiShort.${s}`)}: ${t(`ai.${lj.request.ai[s]}`)}`}
                          </Lozenge>
                        ))}
                      </Inline>
                    ) : (
                      <Lozenge>{t('graph.noRecord')}</Lozenge>
                    )}
                  </ListItem>
                ))}
              </List>
            ) : (
              <Text>{t('graph.linkedNone')}</Text>
            )}

            {(graph.fromJira || []).length > 0 && graph.errors.length === 0 && (
              <Text>
                <Em>{t('graph.fromJira')}</Em>
              </Text>
            )}
            {graph.errors.length > 0 && (
              <SectionMessage appearance="information" title={t('graph.unavailableTitle')}>
                <Text>{t('graph.unavailable')}</Text>
                <List type="unordered">
                  {graph.errors.map((e) => (
                    <ListItem key={e}>{e}</ListItem>
                  ))}
                </List>
              </SectionMessage>
            )}
          </Stack>
        )}
      </Box>

      {/* H. History of the terms: who changed what, and when */}
      {termHistory.length > 0 && (
        <Box xcss={sectionStyle}>
          <Heading size="small">{t('history.title')}</Heading>
          <Text>{t('history.intro')}</Text>
          <DynamicTable
            head={{
              cells: [
                { key: 'at', content: t('history.when') },
                { key: 'by', content: t('history.who') },
                { key: 'what', content: t('history.what') },
              ],
            }}
            rows={[...termHistory].reverse().map((h, i) => ({
              key: `${h.at}-${i}`,
              cells: [
                { key: 'at', content: `${h.at.slice(0, 10)} ${h.at.slice(11, 16)} UTC` },
                { key: 'by', content: h.by ? <User accountId={h.by} /> : '—' },
                {
                  key: 'what',
                  content: (
                    <Stack space="space.050">
                      <Strong>{t(`history.action.${h.action}`)}</Strong>
                      {h.changes.map((c) => (
                        <Text key={c.field}>
                          {fmt(t('history.change'), { field: historyField(c.field, t), from: historyValue(c.field, c.from, t), to: historyValue(c.field, c.to, t) })}
                        </Text>
                      ))}
                    </Stack>
                  ),
                },
              ],
            }))}
            rowsPerPage={10}
          />
        </Box>
      )}
    </Stack>
  );
}

/** Label of a history field (a usage term or an AI stage). */
/** Lower-case the first letter (English labels used inside a sentence). */
function lowerFirst(text) {
  const v = String(text || '');
  return v.charAt(0).toLowerCase() + v.slice(1);
}

function historyField(field, t) {
  if (field.startsWith('ai.')) return `AI: ${t(`aiShort.${field.slice(3)}`)}`;
  return t(`history.field.${field}`);
}

/** A stored value as people read it. */
function historyValue(field, v, t) {
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return '—';
  if (field.startsWith('ai.')) return t(`ai.${v}`);
  if (field === 'media') return v.map((m) => t(`media.${m}`)).join(', ');
  if (field === 'termMonths') return t(`term.${v}`);
  if (field === 'territory') return t(`territory.${v}`);
  if (field === 'exclusive') return t(v ? 'yesno.yes' : 'yesno.no');
  return String(v);
}

ForgeReconciler.render(
  <React.StrictMode>
    <LocaleRoot>{(props) => <Panel {...props} />}</LocaleRoot>
  </React.StrictMode>
);
