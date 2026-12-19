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
  useProductContext,
  useTranslation,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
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
} from './lib/twg';
import { deliveryBlocker } from './lib/property';
import {
  extraUse,
  policyFor,
  policyConflicts,
  applyPolicy,
  takedownState,
  exclusivityClashes,
  licenceText,
} from './lib/extras';
import { LocaleRoot, fmt, formatMoney, missingKey, valueOf } from './lib/ui';

const sectionStyle = xcss({ paddingBlock: 'space.100' });

/**
 * Everything Teamwork Graph tells us about this job.
 * Each part is loaded independently so one failing query does not hide the rest.
 */
function useGraphContext(context, talentId) {
  const [graph, setGraph] = useState({ loading: true, errors: [] });

  useEffect(() => {
    if (!context) return;
    const cloudId = context.cloudId;
    const issueId = context.extension.issue.id;
    const projectId = context.extension.project?.id;
    let cancelled = false;

    const errors = [];
    const safe = (p, label) =>
      p.catch((e) => {
        errors.push(`${label}: ${e.message}`);
        return [];
      });

    (async () => {
      const [graphLinked, jiraLinked, comments, space, talentItems] = await Promise.all([
        safe(linkedWorkItems(cloudId, issueId), 'linked'),
        safe(jiraIssueLinks(cloudId, issueId, context.siteUrl), 'issue links'),
        safe(jobComments(cloudId, issueId), 'comments'),
        projectId ? safe(spaceWorkItems(cloudId, projectId), 'space') : Promise.resolve([]),
        talentId ? safe(talentWorkItems(talentId), 'talent') : Promise.resolve([]),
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
          linked: linked.map((n) => ({ node: n, job: byId[numericIssueId(n)] || null })),
          linkedGrants: jobs.filter((j) => linkedIds.has(String(j.issueId)) && j.status === 'granted'),
          pastGrants: jobs.filter((j) => j.status === 'granted'),
          comments,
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
  const q = useMemo(() => (rateCard ? quote(request, rateCard) : null), [request, rateCard]);
  const warnings = useMemo(() => termWarnings(request), [request]);
  const signals = useMemo(() => uncoveredSignals(request, graph.comments), [request, graph.comments]);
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
    () => (rateCard ? extraUse(request, signals, rateCard, refusedStages) : null),
    [request, signals, rateCard, refusedStages]
  );

  if (!ready || loading || !context) return <Spinner />;

  const granted = job?.status === 'granted';
  // The saved checks come from the backend, which sees every record: the
  // same values the workflow validator reads.
  const blocker = deliveryBlocker(job, checks?.check || 'ok', checks?.exCheck || 'ok');
  const today = new Date().toISOString().slice(0, 10);
  const afterEnd = takedownState(job, today);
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

      {/* C. After the licence ended */}
      {afterEnd === 'open' && (
        <SectionMessage appearance="error" title={fmt(t('takedown.title'), { date: job.endDate })}>
          <Text>{t('takedown.body')}</Text>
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
          <DatePicker id="start" value={request.startDate || undefined} onChange={set('startDate')} isDisabled={granted} />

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
        </Box>
      )}

      {/* 4. Quote */}
      {q && (
        <Box xcss={sectionStyle}>
          <Heading size="small">{t('quote.title')}</Heading>
          {!q.complete && <Text>{t('quote.incomplete')}</Text>}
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

            {signals.length > 0 && (
              <SectionMessage appearance="warning" title={t('graph.signalsTitle')}>
                <Text>{t('graph.signalsBody')}</Text>
                <List type="unordered">
                  {signals.map((s, i) => (
                    <ListItem key={`${s.signal}-${i}`}>
                      <Strong>{t(`signal.${s.signal}`)}</Strong>: {s.excerpt}{' '}
                      {s.webUrl && <Link href={s.webUrl}>{t('graph.openComment')}</Link>}
                    </ListItem>
                  ))}
                </List>
              </SectionMessage>
            )}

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

            {graph.errors.length > 0 && (
              <SectionMessage appearance="information">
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
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <LocaleRoot>{(props) => <Panel {...props} />}</LocaleRoot>
  </React.StrictMode>
);
