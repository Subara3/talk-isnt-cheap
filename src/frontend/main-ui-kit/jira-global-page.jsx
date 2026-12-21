/**
 * Global page: the rights ledger.
 *
 * One place to answer "whose voice is used where, under which terms, until
 * when, and with which AI consent?" for every job the viewer can see.
 *
 * Tabs:
 *   - All recorded terms
 *   - Expiring soon (next 60 days, or already expired)
 *   - AI consent, stage by stage
 *   - Search in Jira (saved JQL over the indexed issue property)
 *   - Talent AI policies (each talent's standing answer for each AI stage)
 *   - Rate card (example rates the agency replaces with its own)
 *   - Sample jobs (administrators: fill a project with example jobs)
 */
import React, { useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Code,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Link,
  LinkButton,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Tag,
  TagGroup,
  Text,
  TextArea,
  Textfield,
  useProductContext,
  useTranslation,
  xcss,
} from '@forge/react';
import { invoke, requestJira } from '@forge/bridge';
import { AI_STAGES, MEDIA, TERMS, TERRITORIES, daysUntil } from './lib/rights';
import { CURRENCIES, POLICY_ANSWERS, RATE_CARD_PRESETS, takedownState, renewalOffer, jobsOfTalent, talentStatement, talentKey, cardFor } from './lib/extras';
import { LocaleRoot, fmt, formatMoney, valueOf } from './lib/ui';
import { voiceTrail } from './lib/twg';

const statStyle = xcss({
  padding: 'space.150',
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderRadius: 'border.radius',
  minWidth: '160px',
});

const today = () => new Date().toISOString().slice(0, 10);

/** A small number tile for the top of the page. */
const Stat = ({ label, value }) => (
  <Box xcss={statStyle}>
    <Stack space="space.050">
      <Text>{label}</Text>
      <Heading size="large">{String(value)}</Heading>
    </Stack>
  </Box>
);

/** Link to a work item inside Jira. */
const JobLink = ({ job, siteUrl }) => <Link href={`${siteUrl || ''}/browse/${job.issueKey}`}>{job.issueKey}</Link>;

const aiAppearance = (v) => (v === 'allow' ? 'moved' : v === 'deny' ? 'removed' : 'default');

/** Rate card editor. Saving is refused by the resolver for non-admins. */
function RateCard({ initial, onSaved, t }) {
  const [card, setCard] = useState(initial);
  const [msg, setMsg] = useState(null);

  const num = (path) => (e) => {
    const v = valueOf(e);
    setCard((c) => {
      const next = JSON.parse(JSON.stringify(c));
      let o = next;
      for (let i = 0; i < path.length - 1; i += 1) o = o[path[i]];
      o[path[path.length - 1]] = v;
      return next;
    });
  };

  const field = (label, path, value) => (
    <Stack space="space.050" key={path.join('.')}>
      <Label labelFor={path.join('-')}>{label}</Label>
      <Textfield id={path.join('-')} type="number" value={String(value)} onChange={num(path)} />
    </Stack>
  );

  const save = async () => {
    setMsg(null);
    try {
      const saved = await invoke('saveRateCard', { rateCard: card });
      setCard(saved);
      onSaved(saved);
      setMsg({ appearance: 'success', text: t('action.cardSaved') });
    } catch (e) {
      setMsg({ appearance: 'error', text: e.message });
    }
  };

  const currencies = CURRENCIES.map((c) => ({ label: c, value: c }));
  // The multipliers do not depend on the currency; only the two base fees do.
  const usePreset = () => setCard((c) => ({ ...c, ...RATE_CARD_PRESETS[c.currency] }));

  return (
    <Stack space="space.200">
      <Text>{t('card.intro')}</Text>
      {msg && <SectionMessage appearance={msg.appearance}><Text>{msg.text}</Text></SectionMessage>}
      <Inline space="space.200" shouldWrap>
        <Stack space="space.050">
          <Label labelFor="currency">{t('card.currency')}</Label>
          <Select
            id="currency"
            options={currencies}
            value={currencies.find((o) => o.value === card.currency)}
            onChange={(o) => setCard((c) => ({ ...c, currency: o.value }))}
          />
        </Stack>
        {field(t('card.sessionBase'), ['sessionBase'], card.sessionBase)}
        {field(t('card.perLine'), ['perLine'], card.perLine)}
        {field(t('card.exclusivityFactor'), ['exclusivityFactor'], card.exclusivityFactor)}
      </Inline>
      <Box>
        <Button onClick={usePreset}>{fmt(t('card.preset'), { currency: card.currency })}</Button>
      </Box>
      <Heading size="xsmall">{t('card.mediaWeight')}</Heading>
      <Inline space="space.200" shouldWrap>
        {MEDIA.map((m) => field(t(`media.${m}`), ['mediaWeight', m], card.mediaWeight[m]))}
      </Inline>
      <Heading size="xsmall">{t('card.termFactor')}</Heading>
      <Inline space="space.200" shouldWrap>
        {TERMS.map((m) => field(t(`term.${m}`), ['termFactor', String(m)], card.termFactor[m]))}
      </Inline>
      <Heading size="xsmall">{t('card.territoryFactor')}</Heading>
      <Inline space="space.200" shouldWrap>
        {TERRITORIES.map((m) => field(t(`territory.${m}`), ['territoryFactor', m], card.territoryFactor[m]))}
      </Inline>
      <Heading size="xsmall">{t('card.aiWeight')}</Heading>
      <Inline space="space.200" shouldWrap>
        {AI_STAGES.map((s) => field(t(`ai.${s}`), ['aiWeight', s], card.aiWeight[s]))}
      </Inline>
      <Box>
        <Button appearance="primary" onClick={save}>{t('action.saveCard')}</Button>
      </Box>
    </Stack>
  );
}

/** YYYY-MM-DD, `days` from today. */
const dayFromToday = (days) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * Ready-made searches over the "talkIsntCheap" issue property, which the app
 * writes on every job and Jira indexes (see jira:entityProperty in the
 * manifest). They open the normal Jira search, so results can be saved as
 * filters, put on dashboards or exported.
 */
function JqlSearches({ t, siteUrl }) {
  const searches = [
    ['aiAllowed', 'voiceAiAllowed = yes ORDER BY voiceEnds ASC'],
    ['consent', 'voiceConsentCheck = conflict'],
    ['ending', `voiceStatus = granted AND voiceEnds <= "${dayFromToday(60)}" ORDER BY voiceEnds ASC`],
    ['perpetual', 'voiceStatus = granted AND voiceTerm = perpetual'],
    ['drafts', 'voiceStatus = draft ORDER BY updated DESC'],
    ['exclusive', 'voiceExclusiveCheck = clash'],
    ['ended', 'voiceStatus = granted AND voiceEnds < startOfDay() AND voiceAfterEnd = none ORDER BY voiceEnds ASC'],
    ['withdrawal', 'voiceWithdrawal = open ORDER BY updated DESC'],
  ];
  return (
    <Stack space="space.200">
      <Text>{t('jql.intro')}</Text>
      {searches.map(([key, jql]) => (
        <Stack key={key} space="space.050">
          <Inline space="space.100" alignBlock="center">
            <LinkButton href={`${siteUrl || ''}/issues/?jql=${encodeURIComponent(jql)}`}>{t(`jql.${key}`)}</LinkButton>
          </Inline>
          <Code>{jql}</Code>
        </Stack>
      ))}
      <Text>{t('jql.fields')}</Text>
    </Stack>
  );
}

/**
 * Talents' standing AI policies. A policy is the talent's own answer for each
 * AI stage; the panel applies it to every new job and flags jobs that allow
 * what the talent refuses (the workflow validator then blocks delivery).
 */
function Policies({ t, siteUrl, locale, currency, onChanged }) {
  const [list, setList] = useState(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const emptyForm = () => ({ name: '', ai: { training: 'ask', generation: 'ask', use: 'ask' }, note: '', rates: { sessionBase: '', perLine: '' } });
  const [form, setForm] = useState(emptyForm());
  const [formKey, setFormKey] = useState(0); // redraws the uncontrolled text fields
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [withdrawal, setWithdrawal] = useState(null); // result of the last save

  const load = () => invoke('listPolicies').then((r) => { setList(r.policies); setIsAdmin(r.isAdmin); onChanged?.(r.policies); }).catch((e) => setMsg({ appearance: 'error', text: e.message }));
  useEffect(() => {
    load();
  }, []);

  const options = POLICY_ANSWERS.map((v) => ({ label: t(`policy.${v}`), value: v }));
  const edit = (p) => {
    setForm({ name: p.name, ai: { ...p.ai }, note: p.note || '', rates: { sessionBase: p.rates?.sessionBase ?? '', perLine: p.rates?.perLine ?? '' } });
    setFormKey((k) => k + 1);
  };
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await invoke('savePolicy', { policy: form });
      setWithdrawal(res?.withdrawal?.stages?.length ? res.withdrawal : null);
      setMsg({ appearance: 'success', text: fmt(t('policy.saved'), { name: form.name }) });
      setForm(emptyForm());
      setFormKey((k) => k + 1);
      await load();
    } catch (e) {
      setMsg({ appearance: 'error', text: e.message });
    } finally {
      setBusy(false);
    }
  };
  const remove = async (name) => {
    setBusy(true);
    try {
      await invoke('deletePolicy', { name });
      await load();
    } catch (e) {
      setMsg({ appearance: 'error', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  if (!list) return <Spinner />;
  return (
    <Stack space="space.200">
      <Text>{t('policy.intro')}</Text>
      {msg && <SectionMessage appearance={msg.appearance}><Text>{msg.text}</Text></SectionMessage>}
      {withdrawal && (
        <SectionMessage
          appearance={withdrawal.jobs.length ? 'error' : 'information'}
          title={withdrawal.jobs.length ? fmt(t(withdrawal.jobs.length === 1 ? 'withdrawal.savedTitleOne' : 'withdrawal.savedTitle'), { count: withdrawal.jobs.length }) : undefined}
        >
          {withdrawal.jobs.length ? (
            <Text>{fmt(t('withdrawal.savedBody'), { stages: withdrawal.stages.map((s) => t(`aiShort.${s}`)).join(', ') })}</Text>
          ) : (
            <Text>{t('withdrawal.savedNone')}</Text>
          )}
          {withdrawal.jobs.length > 0 && (
            <DynamicTable
              head={{
                cells: [
                  { key: 'job', content: t('ledger.job') },
                  { key: 'client', content: t('ledger.client') },
                  { key: 'stages', content: t('withdrawal.stages') },
                  { key: 'end', content: t('ledger.ends') },
                ],
              }}
              rows={withdrawal.jobs.map((j) => ({
                key: j.issueId,
                cells: [
                  { key: 'job', content: <Link href={`${siteUrl || ''}/browse/${j.issueKey}`}>{j.issueKey}</Link> },
                  { key: 'client', content: j.request?.client || '' },
                  { key: 'stages', content: j.withdrawal.stages.map((s) => t(`aiShort.${s}`)).join(', ') },
                  { key: 'end', content: j.endDate || t('term.0') },
                ],
              }))}
            />
          )}
          {withdrawal.hidden > 0 && <Text>{fmt(t('withdrawal.savedHidden'), { count: withdrawal.hidden })}</Text>}
        </SectionMessage>
      )}
      <DynamicTable
        head={{
          cells: [
            { key: 'name', content: t('ledger.talent') },
            ...AI_STAGES.map((s) => ({ key: s, content: t(`aiShort.${s}`) })),
            { key: 'rates', content: t('rates.column') },
            { key: 'note', content: t('policy.note') },
            { key: 'actions', content: '' },
          ],
        }}
        rows={list
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((p) => ({
            key: p.name,
            cells: [
              { key: 'name', content: p.name },
              ...AI_STAGES.map((s) => ({
                key: s,
                content: <Lozenge appearance={p.ai[s] === 'deny' ? 'removed' : p.ai[s] === 'allow' ? 'moved' : 'default'}>{t(`policy.${p.ai[s]}`)}</Lozenge>,
              })),
              {
                key: 'rates',
                content: p.rates
                  ? [
                      p.rates.sessionBase !== null ? `${t('rates.session')} ${formatMoney(p.rates.sessionBase, currency, locale)}` : null,
                      p.rates.perLine !== null ? `${t('rates.line')} ${formatMoney(p.rates.perLine, currency, locale)}` : null,
                    ].filter(Boolean).join(' / ')
                  : t('rates.agency'),
              },
              { key: 'note', content: p.note || '' },
              {
                key: 'actions',
                content: (
                  <Inline space="space.050">
                    <Button onClick={() => edit(p)} isDisabled={busy}>{t('policy.edit')}</Button>
                    {isAdmin && <Button appearance="subtle" onClick={() => remove(p.name)} isDisabled={busy}>{t('policy.delete')}</Button>}
                  </Inline>
                ),
              },
            ],
          }))}
        emptyView={<Text>{t('policy.empty')}</Text>}
      />
      <Heading size="xsmall">{t('policy.formTitle')}</Heading>
      <Stack space="space.100" key={formKey}>
        <Label labelFor="policy-name">{t('ledger.talent')}</Label>
        <Textfield id="policy-name" defaultValue={form.name} onChange={(e) => { const v = valueOf(e); setForm((f) => ({ ...f, name: v })); }} />
        <Inline space="space.200" shouldWrap>
          {AI_STAGES.map((s) => (
            <Stack key={s} space="space.050">
              <Label labelFor={`policy-${s}`}>{t(`ai.${s}`)}</Label>
              <Select
                id={`policy-${s}`}
                options={options}
                value={options.find((o) => o.value === form.ai[s])}
                onChange={(o) => setForm((f) => ({ ...f, ai: { ...f.ai, [s]: o.value } }))}
              />
            </Stack>
          ))}
        </Inline>
        <Text>{t(isAdmin ? 'rates.intro' : 'rates.adminOnly')}</Text>
        <Inline space="space.200" shouldWrap>
          {['sessionBase', 'perLine'].map((f) => (
            <Stack key={f} space="space.050">
              <Label labelFor={`policy-${f}`}>{fmt(t(f === 'sessionBase' ? 'rates.sessionLabel' : 'rates.lineLabel'), { currency })}</Label>
              <Textfield
                id={`policy-${f}`}
                type="number"
                isDisabled={!isAdmin}
                defaultValue={String(form.rates?.[f] ?? '')}
                onChange={(e) => {
                  const v = valueOf(e);
                  setForm((x) => ({ ...x, rates: { ...x.rates, [f]: v } }));
                }}
              />
            </Stack>
          ))}
        </Inline>
        <Label labelFor="policy-note">{t('policy.note')}</Label>
        <Textfield id="policy-note" defaultValue={form.note} onChange={(e) => { const v = valueOf(e); setForm((f) => ({ ...f, note: v })); }} />
        <Box>
          <Button appearance="primary" onClick={save} isDisabled={busy || !form.name.trim()}>{t('policy.save')}</Button>
        </Box>
      </Stack>
    </Stack>
  );
}

/** Administrators: post the expiry reminders now. */
function ReminderButton({ t }) {
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const n = await invoke('runExpiryCheck');
      setMsg({ appearance: 'success', text: fmt(t('reminder.done'), { count: n }) });
    } catch (e) {
      setMsg({ appearance: 'error', text: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack space="space.100">
      {msg && <SectionMessage appearance={msg.appearance}><Text>{msg.text}</Text></SectionMessage>}
      <Box>
        <Button onClick={run} isDisabled={busy}>{t('reminder.run')}</Button>
      </Box>
    </Stack>
  );
}

/** Administrators: create example jobs in a project of their choice. */
function SampleJobs({ t, onCreated }) {
  const [projects, setProjects] = useState(null);
  const [project, setProject] = useState(null);
  const [team, setTeam] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    requestJira('/rest/api/3/project/search?maxResults=50&orderBy=name')
      .then((r) => r.json())
      .then((b) => setProjects((b.values || []).map((p) => ({ label: `${p.name} (${p.key})`, value: p.key }))))
      .catch(() => setProjects([]));
  }, []);

  const create = async () => {
    setBusy(true);
    setMsg(null);
    try {
      // The backend works in steps of a few seconds; call it until it is done.
      const keys = [];
      for (let step = 0; step < 30; step += 1) {
        const r = await invoke('createSamples', { projectKey: project.value, teamProjectKey: team?.value || null });
        keys.push(...r.added);
        setMsg({ appearance: 'information', text: fmt(t('samples.progress'), { count: keys.length }) });
        if (r.done) break;
      }
      setMsg({
        appearance: 'success',
        text: keys.length ? fmt(t('samples.done'), { keys: keys.join(', ') }) : t('samples.none'),
      });
      onCreated();
    } catch (e) {
      setMsg({ appearance: 'error', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  if (!projects) return <Spinner />;
  return (
    <Stack space="space.200">
      <Text>{t('samples.intro')}</Text>
      {msg && <SectionMessage appearance={msg.appearance}><Text>{msg.text}</Text></SectionMessage>}
      <Label labelFor="sample-project">{t('samples.project')}</Label>
      <Select id="sample-project" options={projects} value={project} onChange={setProject} />
      <Label labelFor="sample-team">{t('samples.teamProject')}</Label>
      <Text>{t('samples.teamHelp')}</Text>
      <Select
        id="sample-team"
        isClearable
        options={projects.filter((p) => p.value !== project?.value)}
        value={team}
        onChange={setTeam}
      />
      <Box>
        <Button appearance="primary" onClick={create} isDisabled={!project || busy}>
          {t(busy ? 'samples.creating' : 'samples.create')}
        </Button>
      </Box>
    </Stack>
  );
}

/**
 * One voice at a time: every recorded licence of a talent, and a statement
 * the agency can send to the talent (English and Japanese).
 */
function Talents({ t, jobs, locale, siteUrl }) {
  const names = [...new Map(
    jobs.filter((j) => j.status === 'granted').map((j) => j.request.talent || j.talentName).filter(Boolean).map((n) => [talentKey(n), n])
  ).values()].sort();
  const [name, setName] = useState(names[0] || null);
  if (!names.length) return <Text>{t('ledger.empty')}</Text>;
  const now = today();
  const mine = jobsOfTalent(jobs, name);
  const running = mine.filter((j) => takedownState(j, now) === 'none').length;
  const aiAllowed = mine.filter((j) => AI_STAGES.some((s) => j.request.ai[s] === 'allow')).length;
  const currency = mine[0]?.quote?.currency || 'USD';
  const earned = mine.reduce((sum, j) => sum + (j.quote?.total || 0), 0);
  return (
    <Stack space="space.200">
      <Text>{t('talents.intro')}</Text>
      <Box xcss={xcss({ maxWidth: '360px' })}>
        <Label labelFor="talent-pick">{t('ledger.talent')}</Label>
        <Select
          inputId="talent-pick"
          options={names.map((n) => ({ label: n, value: n }))}
          value={{ label: name, value: name }}
          onChange={(o) => setName(o?.value || names[0])}
        />
      </Box>
      <Inline space="space.200" shouldWrap>
        <Stat label={t('talents.licences')} value={mine.length} />
        <Stat label={t('talents.running')} value={running} />
        <Stat label={t('talents.ai')} value={aiAllowed} />
        <Stat label={t('talents.earned')} value={formatMoney(earned, currency, locale)} />
      </Inline>
      <DynamicTable
        head={{
          cells: [
            { key: 'job', content: t('ledger.job') },
            { key: 'client', content: t('ledger.client') },
            { key: 'media', content: t('ledger.media') },
            { key: 'ends', content: t('ledger.ends') },
            { key: 'ai', content: `AI (${AI_STAGES.map((s) => t(`aiShort.${s}`)).join(' / ')})` },
            { key: 'state', content: t('gadget.state') },
          ],
        }}
        rows={mine.map((j) => {
          const st = takedownState(j, now);
          return {
            key: j.issueId,
            cells: [
              { key: 'job', content: <JobLink job={j} siteUrl={siteUrl} /> },
              { key: 'client', content: j.request.client },
              { key: 'media', content: j.request.media.map((m) => t(`media.${m}`)).join(', ') },
              { key: 'ends', content: j.request.termMonths === 0 ? t('term.0') : j.endDate },
              {
                key: 'ai',
                content: (
                  <Inline space="space.050">
                    {AI_STAGES.map((s) => (
                      <Lozenge key={s} appearance={aiAppearance(j.request.ai[s])}>{t(`ai.${j.request.ai[s]}`)}</Lozenge>
                    ))}
                  </Inline>
                ),
              },
              {
                key: 'state',
                content:
                  st === 'none' ? <Lozenge appearance="success">{t('talents.stateRunning')}</Lozenge>
                  : st === 'open' ? <Lozenge appearance="removed">{t('takedown.stateOpen')}</Lozenge>
                  : <Lozenge>{t(`talents.state_${st}`)}</Lozenge>,
              },
            ],
          };
        })}
      />
      <Label labelFor="statement-en">{t('talents.statementEn')}</Label>
      <TextArea id="statement-en" value={talentStatement(name, jobs, 'en', (n, c) => formatMoney(n, c, 'en-US'), now)} isReadOnly resize="auto" minimumRows={10} />
      <Label labelFor="statement-ja">{t('talents.statementJa')}</Label>
      <TextArea id="statement-ja" value={talentStatement(name, jobs, 'ja', (n, c) => formatMoney(n, c, 'ja-JP'), now)} isReadOnly resize="auto" minimumRows={10} />
    </Stack>
  );
}

/**
 * Setup checklist: what this site has and what is still to do, so someone
 * trying the app (a new agency, or a judge) knows the next step. Each item is
 * checked live; the two that cannot be read by the app are listed as steps.
 */
/** The Teamwork Graph connector line of the checklist. */
function connectorItem(c, t) {
  if (!c?.connected) return { key: 'connector', ok: false, optional: true, text: t('setup.connectorTodo') };
  const last = c.last;
  const parts = [t('setup.connectorOk')];
  if (last) parts.push(fmt(t('setup.connectorSent'), { accepted: last.accepted, sent: last.sent, at: (last.at || '').slice(0, 16).replace('T', ' ') }));
  if (last?.error) parts.push(fmt(t('setup.connectorError'), { error: last.error }));
  if (c.readBack?.found) parts.push(fmt(t('setup.connectorRead'), { key: c.readBack.issueKey }));
  else if (c.readBack) parts.push(fmt(t('setup.connectorNotRead'), { key: c.readBack.issueKey }));
  return { key: 'connector', ok: !last?.error, text: parts.join(' ') };
}

/** Administrators: send every licence to Teamwork Graph again. */
function PushButton({ t, onDone }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      appearance="subtle"
      isDisabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await invoke('pushLicencesNow');
        } finally {
          setBusy(false);
          onDone();
        }
      }}
    >
      {t('setup.connectorPush')}
    </Button>
  );
}

function Setup({ t, context, jobs }) {
  const [status, setStatus] = useState(null);
  const [graph, setGraph] = useState('checking'); // ok | failed | skipped | checking
  const [open, setOpen] = useState(null); // null = decide from the results
  const run = async () => {
    setStatus(null);
    setGraph('checking');
    invoke('setupStatus').then(setStatus).catch(() => setStatus({ error: true }));
    const job = (jobs || []).find((j) => j.status === 'granted') || (jobs || [])[0];
    if (!job || !context?.cloudId) {
      setGraph('skipped');
      return;
    }
    try {
      await voiceTrail(context.cloudId, job.issueId);
      setGraph('ok');
    } catch (e) {
      setGraph('failed');
    }
  };
  useEffect(() => {
    run();
  }, []);

  if (!status) return <Spinner size="small" />;
  const site = context?.siteUrl || '';
  const items = [
    { key: 'jira', ok: true, text: t('setup.jira') },
    // Confluence is needed for the macros and pages; when the graph already answers it is optional.
    { key: 'confluence', ok: !!status.confluence, optional: graph === 'ok', text: t(status.confluence ? 'setup.confluenceOk' : 'setup.confluenceTodo') },
    {
      key: 'graph',
      ok: graph === 'ok' ? true : graph === 'checking' ? null : false,
      text: t(
        graph === 'ok'
          ? 'setup.graphOk'
          : graph === 'skipped'
            ? 'setup.graphSkipped'
            : graph === 'checking'
              ? 'setup.graphChecking'
              : status.confluence
                ? 'setup.graphFailed'
                : 'setup.graphFailedNoConfluence'
      ),
    },
    {
      key: 'jobs',
      ok: status.jobs > 0,
      text: status.jobs > 0 ? fmt(t('setup.jobsOk'), { count: status.jobs, granted: status.granted }) : t('setup.jobsTodo'),
    },
    { key: 'policies', ok: status.policies > 0, text: status.policies > 0 ? fmt(t('setup.policiesOk'), { count: status.policies }) : t('setup.policiesTodo') },
    { key: 'rates', ok: status.rateCard, text: t(status.rateCard ? 'setup.ratesOk' : 'setup.ratesTodo') },
    connectorItem(status.connector, t),
  ];
  const steps = [
    { key: 'validator', text: t('setup.validator'), href: `${site}/jira/settings/issues/workflows` },
    { key: 'automation', text: t('setup.automation'), href: `${site}/jira/settings/automation` },
  ];
  const missing = items.filter((i) => i.ok === false && !i.optional).length;
  const shown = open ?? missing > 0;
  const mark = (ok) =>
    ok === null ? <Lozenge>{t('setup.checking')}</Lozenge> : <Lozenge appearance={ok ? 'success' : 'moved'}>{t(ok ? 'setup.done' : 'setup.todo')}</Lozenge>;
  return (
    <Box xcss={xcss({ borderColor: 'color.border', borderWidth: 'border.width', borderStyle: 'solid', borderRadius: 'border.radius', padding: 'space.200' })}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" spread="space-between">
          <Text>
            <Strong>{t('setup.title')}</Strong> {missing ? fmt(t(missing === 1 ? 'setup.summaryTodoOne' : 'setup.summaryTodo'), { count: missing }) : t('setup.summaryDone')}
          </Text>
          <Inline space="space.050">
            <Button appearance="subtle" onClick={run}>{t('setup.recheck')}</Button>
            <Button appearance="subtle" onClick={() => setOpen(!shown)}>{t(shown ? 'setup.hide' : 'setup.show')}</Button>
          </Inline>
        </Inline>
        {shown && (
          <Stack space="space.075">
            {items.map((i) => (
              <Inline key={i.key} space="space.100" alignBlock="center">
                {i.optional && i.ok === false ? <Lozenge>{t('setup.optional')}</Lozenge> : mark(i.ok)}
                <Text>{i.text}</Text>
                {i.key === 'connector' && i.ok && status.isAdmin && <PushButton t={t} onDone={run} />}
              </Inline>
            ))}
            <Text>{t('setup.manual')}</Text>
            {steps.map((s) => (
              <Inline key={s.key} space="space.100" alignBlock="center">
                <Lozenge>{t('setup.step')}</Lozenge>
                <Text>
                  {s.text} <Link href={s.href} openNewTab>{t('setup.open')}</Link>
                </Text>
              </Inline>
            ))}
          </Stack>
        )}
      </Stack>
    </Box>
  );
}

function Ledger({ languageButton }) {
  const { ready, t, locale } = useTranslation();
  const context = useProductContext();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const load = () => invoke('listJobs').then(setData).catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);

  const derived = useMemo(() => {
    if (!data) return null;
    const now = today();
    const granted = data.jobs
      .filter((j) => j.status === 'granted')
      .sort((a, b) => (a.issueKey < b.issueKey ? -1 : 1));
    const withDays = granted.map((j) => ({
      ...j,
      days: daysUntil(j.endDate, now),
      after: takedownState(j, now),
      renewal: renewalOffer(j, cardFor(data.rateCard, data.policies, j.request?.talent), now),
    }));
    const renewals = withDays.filter((j) => j.renewal);
    return {
      granted: withDays,
      drafts: data.jobs.filter((j) => j.status !== 'granted').length,
      expiring: withDays.filter((j) => j.days !== null && j.days <= 60).sort((a, b) => a.days - b.days),
      perpetual: granted.filter((j) => j.request.termMonths === 0).length,
      aiAllowed: granted.filter((j) => AI_STAGES.some((s) => j.request.ai[s] === 'allow')).length,
      endedOpen: withDays.filter((j) => j.after === 'open').length,
      renewalValue: renewals.reduce((sum, j) => sum + j.renewal.fee, 0),
    };
  }, [data]);

  if (!ready) return <Spinner />;
  if (error) return <SectionMessage appearance="error" title={t('app.error')}><Text>{error}</Text></SectionMessage>;
  if (!derived) return <Spinner />;

  const money = (j) => formatMoney(j.quote.total, j.quote.currency, locale);
  const ends = (j) => (j.endDate ? j.endDate : t('ledger.perpetual'));

  const allRows = derived.granted.map((j) => ({
    key: j.issueId,
    cells: [
      { key: 'job', content: <JobLink job={j} siteUrl={context?.siteUrl} /> },
      { key: 'talent', content: j.talentName || t('ledger.unassigned') },
      { key: 'client', content: j.request.client },
      {
        key: 'media',
        content: (
          <TagGroup>
            {j.request.media.map((m) => <Tag key={m} text={t(`media.${m}`)} />)}
          </TagGroup>
        ),
      },
      { key: 'territory', content: t(`territory.${j.request.territory}`) },
      { key: 'ends', content: j.endDate ? ends(j) : <Lozenge appearance="removed">{t('ledger.perpetual')}</Lozenge> },
      { key: 'excl', content: t(j.request.exclusive ? 'yesno.yes' : 'yesno.no') },
      {
        key: 'ai',
        content: (
          <Inline space="space.050">
            {AI_STAGES.map((s) => (
              <Lozenge key={s} appearance={aiAppearance(j.request.ai[s])}>{t(`ai.${j.request.ai[s]}`)}</Lozenge>
            ))}
          </Inline>
        ),
      },
      { key: 'total', content: money(j) },
    ],
  }));

  const allHead = {
    cells: [
      { key: 'job', content: t('ledger.job') },
      { key: 'talent', content: t('ledger.talent') },
      { key: 'client', content: t('ledger.client') },
      { key: 'media', content: t('ledger.media') },
      { key: 'territory', content: t('ledger.territory') },
      { key: 'ends', content: t('ledger.ends') },
      { key: 'excl', content: t('ledger.exclusive') },
      { key: 'ai', content: `AI (${AI_STAGES.map((s) => t(`aiShort.${s}`)).join(' / ')})` },
      { key: 'total', content: t('ledger.total') },
    ],
  };

  const expiringRows = derived.expiring.map((j) => ({
    key: j.issueId,
    cells: [
      { key: 'job', content: <JobLink job={j} siteUrl={context?.siteUrl} /> },
      { key: 'talent', content: j.talentName || t('ledger.unassigned') },
      { key: 'client', content: j.request.client },
      { key: 'ends', content: j.endDate },
      {
        key: 'days',
        content: j.days < 0 ? <Lozenge appearance="removed">{t('ledger.expired')}</Lozenge> : <Lozenge appearance="moved">{String(j.days)}</Lozenge>,
      },
      { key: 'renewal', content: j.renewal ? formatMoney(j.renewal.fee, j.renewal.currency, locale) : '' },
      {
        key: 'after',
        content:
          j.after === 'open' ? (
            <Lozenge appearance="removed">{t('takedown.stateOpen')}</Lozenge>
          ) : j.after === 'removed' ? (
            <Lozenge appearance="success">{t('takedown.stateRemoved')}</Lozenge>
          ) : (
            ''
          ),
      },
    ],
  }));

  const aiRows = derived.granted.map((j) => ({
    key: j.issueId,
    cells: [
      { key: 'talent', content: j.talentName || t('ledger.unassigned') },
      { key: 'job', content: <JobLink job={j} siteUrl={context?.siteUrl} /> },
      { key: 'client', content: j.request.client },
      ...AI_STAGES.map((s) => ({
        key: s,
        content: <Lozenge appearance={aiAppearance(j.request.ai[s])}>{t(`ai.${j.request.ai[s]}`)}</Lozenge>,
      })),
      { key: 'ends', content: ends(j) },
    ],
  }));

  return (
    <Stack space="space.300">
      {/* Jira already shows the page title, so only the language switch goes here. */}
      <Inline alignInline="end">{languageButton(locale, t('app.switchLanguage'))}</Inline>

      {/* key: check again when the sample jobs add the first jobs. */}
      <Setup key={data.jobs.length > 0 ? 'jobs' : 'empty'} t={t} context={context} jobs={data.jobs} />

      <Inline space="space.200" shouldWrap>
        <Stat label={t('ledger.statGrants')} value={derived.granted.length} />
        <Stat label={t('ledger.statExpiring')} value={derived.expiring.length} />
        <Stat label={t('ledger.statPerpetual')} value={derived.perpetual} />
        <Stat label={t('ledger.statAi')} value={derived.aiAllowed} />
        <Stat label={t('ledger.statEndedOpen')} value={derived.endedOpen} />
        <Stat label={t('renewal.stat')} value={formatMoney(derived.renewalValue, data.rateCard?.currency || 'USD', locale)} />
      </Inline>
      {derived.drafts > 0 && <Text>{fmt(t('ledger.drafts'), { count: derived.drafts })}</Text>}

      <Tabs id="ledger-tabs">
        <TabList>
          <Tab>{t('ledger.tabAll')}</Tab>
          <Tab>{t('ledger.tabExpiring')}</Tab>
          <Tab>{t('ledger.tabAi')}</Tab>
          <Tab>{t('talents.tab')}</Tab>
          <Tab>{t('ledger.tabJql')}</Tab>
          <Tab>{t('ledger.tabPolicies')}</Tab>
          <Tab>{t('ledger.tabCard')}</Tab>
          {data.isAdmin && <Tab>{t('ledger.tabSamples')}</Tab>}
        </TabList>
        <TabPanel>
          <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
            <DynamicTable head={allHead} rows={allRows} emptyView={<Text>{t('ledger.empty')}</Text>} rowsPerPage={20} />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
            <Stack space="space.150">
            <Text>{t('reminder.intro')}</Text>
            {data.isAdmin && <ReminderButton t={t} />}
            <DynamicTable
              head={{
                cells: [
                  { key: 'job', content: t('ledger.job') },
                  { key: 'talent', content: t('ledger.talent') },
                  { key: 'client', content: t('ledger.client') },
                  { key: 'ends', content: t('ledger.ends') },
                  { key: 'days', content: t('ledger.daysLeft') },
                  { key: 'renewal', content: t('renewal.column') },
                  { key: 'after', content: t('takedown.column') },
                ],
              }}
              rows={expiringRows}
              emptyView={<Text>{t('ledger.expiringNone')}</Text>}
            />
            </Stack>
          </Box>
        </TabPanel>
        <TabPanel>
          <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
            <DynamicTable
              head={{
                cells: [
                  { key: 'talent', content: t('ledger.talent') },
                  { key: 'job', content: t('ledger.job') },
                  { key: 'client', content: t('ledger.client') },
                  ...AI_STAGES.map((s) => ({ key: s, content: t(`aiShort.${s}`) })),
                  { key: 'ends', content: t('ledger.ends') },
                ],
              }}
              rows={aiRows}
              emptyView={<Text>{t('ledger.empty')}</Text>}
            />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
            <Talents t={t} jobs={data.jobs} locale={locale} siteUrl={context?.siteUrl} />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
            <JqlSearches t={t} siteUrl={context?.siteUrl} />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
            <Policies
              t={t}
              siteUrl={context?.siteUrl}
              locale={locale}
              currency={data.rateCard?.currency || 'USD'}
              onChanged={(policies) => setData((d) => ({ ...d, policies }))}
            />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
            <RateCard initial={data.rateCard} onSaved={(rc) => setData((d) => ({ ...d, rateCard: rc }))} t={t} />
          </Box>
        </TabPanel>
        {data.isAdmin && (
          <TabPanel>
            <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
              <SampleJobs t={t} onCreated={load} />
            </Box>
          </TabPanel>
        )}
      </Tabs>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <LocaleRoot>{(props) => <Ledger {...props} />}</LocaleRoot>
  </React.StrictMode>
);
