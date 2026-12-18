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
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Tag,
  TagGroup,
  Text,
  Textfield,
  useProductContext,
  useTranslation,
  xcss,
} from '@forge/react';
import { invoke, requestJira } from '@forge/bridge';
import { AI_STAGES, MEDIA, TERMS, TERRITORIES, daysUntil } from './lib/rights';
import { LocaleRoot, fmt, formatMoney, valueOf } from './lib/ui';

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

  const currencies = ['USD', 'JPY', 'EUR', 'GBP'].map((c) => ({ label: c, value: c }));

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
      const keys = await invoke('createSamples', { projectKey: project.value });
      setMsg({ appearance: 'success', text: fmt(t('samples.done'), { keys: keys.join(', ') }) });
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
      <Box>
        <Button appearance="primary" onClick={create} isDisabled={!project || busy}>
          {t(busy ? 'samples.creating' : 'samples.create')}
        </Button>
      </Box>
    </Stack>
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
    const withDays = granted.map((j) => ({ ...j, days: daysUntil(j.endDate, now) }));
    return {
      granted: withDays,
      drafts: data.jobs.filter((j) => j.status !== 'granted').length,
      expiring: withDays.filter((j) => j.days !== null && j.days <= 60).sort((a, b) => a.days - b.days),
      perpetual: granted.filter((j) => j.request.termMonths === 0).length,
      aiAllowed: granted.filter((j) => AI_STAGES.some((s) => j.request.ai[s] === 'allow')).length,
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

      <Inline space="space.200" shouldWrap>
        <Stat label={t('ledger.statGrants')} value={derived.granted.length} />
        <Stat label={t('ledger.statExpiring')} value={derived.expiring.length} />
        <Stat label={t('ledger.statPerpetual')} value={derived.perpetual} />
        <Stat label={t('ledger.statAi')} value={derived.aiAllowed} />
      </Inline>
      {derived.drafts > 0 && <Text>{fmt(t('ledger.drafts'), { count: derived.drafts })}</Text>}

      <Tabs id="ledger-tabs">
        <TabList>
          <Tab>{t('ledger.tabAll')}</Tab>
          <Tab>{t('ledger.tabExpiring')}</Tab>
          <Tab>{t('ledger.tabAi')}</Tab>
          <Tab>{t('ledger.tabJql')}</Tab>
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
            <JqlSearches t={t} siteUrl={context?.siteUrl} />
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
