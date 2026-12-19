/**
 * Confluence macro: the usage rights of one voice job, on any page.
 *
 * Scripts, contracts and campaign briefs live in Confluence. Put this macro
 * on the page, enter the job's work item key (for example VA-10), and the
 * page shows what the recording may be used for, until when, the AI consent
 * and whether the job is ready to deliver. The terms are read live, so the
 * page never shows an outdated copy, and only to people who can open the
 * work item in Jira.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  Textfield,
  useConfig,
  useProductContext,
  useTranslation,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { AI_STAGES } from './lib/rights';
import { takedownState } from './lib/extras';
import { LocaleRoot, fmt, formatMoney } from './lib/ui';

const aiAppearance = (v) => (v === 'allow' ? 'moved' : v === 'deny' ? 'removed' : 'default');

function Rights() {
  const { ready, t, locale } = useTranslation();
  const config = useConfig();
  const context = useProductContext();
  const issueKey = String(config?.issueKey || '').trim();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!issueKey) return;
    setData(null);
    invoke('getMacroJob', { issueKey }).then(setData).catch((e) => setError(e.message));
  }, [issueKey]);

  if (!ready) return <Spinner />;
  if (!issueKey) return <SectionMessage title={t('macro.title')}><Text>{t('macro.empty')}</Text></SectionMessage>;
  if (error) return <Text>{error}</Text>;
  if (!data) return <Spinner size="small" />;
  if (data.error) return <SectionMessage appearance="warning"><Text>{fmt(t(`macro.${data.error}`), { key: issueKey })}</Text></SectionMessage>;

  const { job, blocker } = data;
  const r = job?.request;
  const siteUrl = context?.siteUrl || '';
  const jiraLink = <Link href={`${siteUrl}/browse/${data.issueKey}`}>{data.issueKey}</Link>;

  if (!r) {
    return (
      <SectionMessage appearance="warning" title={fmt(t('macro.heading'), { key: data.issueKey })}>
        <Text>{t('macro.noTerms')} {jiraLink}</Text>
      </SectionMessage>
    );
  }

  const afterEnd = takedownState(job, new Date().toISOString().slice(0, 10));
  const state =
    afterEnd === 'open'
      ? { appearance: 'error', text: fmt(t('takedown.title'), { date: job.endDate }) }
      : blocker
        ? { appearance: 'warning', text: t(`delivery.${blocker}`) }
        : { appearance: 'success', text: t('delivery.readyTitle') };

  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center">
        <Heading size="small">{fmt(t('macro.heading'), { key: data.issueKey })}</Heading>
        <Lozenge appearance={job.status === 'granted' ? 'success' : 'default'}>
          {t(job.status === 'granted' ? 'status.granted' : 'status.draft')}
        </Lozenge>
      </Inline>
      <Text>
        {jiraLink} · {data.issueSummary}
      </Text>
      <SectionMessage appearance={state.appearance}>
        <Text>{state.text}</Text>
      </SectionMessage>
      <Text>
        <Strong>{t('ledger.talent')}: </Strong>
        {r.talent || '—'} · <Strong>{t('ledger.client')}: </Strong>
        {r.client || '—'}
      </Text>
      <Text>
        <Strong>{t('macro.allowed')}: </Strong>
        {(r.media || []).map((m) => t(`media.${m}`)).join(', ') || '—'}
      </Text>
      <Text>
        <Strong>{t('ledger.territory')}: </Strong>
        {r.territory ? t(`territory.${r.territory}`) : '—'} · <Strong>{t('ledger.exclusive')}: </Strong>
        {r.exclusive === null || r.exclusive === undefined ? '—' : t(r.exclusive ? 'yesno.yes' : 'yesno.no')}
      </Text>
      <Text>
        <Strong>{t('ledger.ends')}: </Strong>
        {job.endDate || (r.termMonths === 0 ? t('ledger.perpetual') : '—')} · <Strong>{t('ledger.total')}: </Strong>
        {formatMoney(job.quote.total, job.quote.currency, locale)}
      </Text>
      <Inline space="space.050" shouldWrap>
        {AI_STAGES.map((s) => (
          <Lozenge key={s} appearance={aiAppearance(r.ai[s])}>
            {`${t(`aiShort.${s}`)}: ${t(`ai.${r.ai[s]}`)}`}
          </Lozenge>
        ))}
      </Inline>
      <Text>{t('macro.outside')}</Text>
    </Stack>
  );
}

const Config = () => (
  <>
    <Label>Work item key (for example VA-10)</Label>
    <Textfield name="issueKey" />
  </>
);

ForgeReconciler.render(
  <React.StrictMode>
    <LocaleRoot>{() => <Rights />}</LocaleRoot>
  </React.StrictMode>
);

ForgeReconciler.addConfig(<Config />);
