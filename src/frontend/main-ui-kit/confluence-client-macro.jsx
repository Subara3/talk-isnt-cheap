/**
 * Confluence macro: every voice licence one client holds.
 *
 * Put it on the client's page (an account page, a campaign hub) and enter
 * the client's name. The page lists what the client may use each recording
 * for, until when, and what the talent agreed about AI, read live from the
 * rights ledger, and only for jobs the viewer can open in Jira.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  DynamicTable,
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  useConfig,
  useProductContext,
  useTranslation,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { AI_STAGES } from './lib/rights';
import { takedownState } from './lib/extras';
import { LocaleRoot, fmt } from './lib/ui';

const aiAppearance = (v) => (v === 'allow' ? 'moved' : v === 'deny' ? 'removed' : 'default');

function ClientLicences() {
  const { ready, t } = useTranslation();
  const config = useConfig();
  const context = useProductContext();
  const client = String(config?.client || '').trim();
  const [jobs, setJobs] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!client) return;
    setJobs(null);
    invoke('getClientJobs', { client }).then((r) => setJobs(r.jobs)).catch((e) => setError(e.message));
  }, [client]);

  if (!ready) return <Spinner />;
  if (!client) return <SectionMessage title={t('clientMacro.title')}><Text>{t('clientMacro.empty')}</Text></SectionMessage>;
  if (error) return <Text>{error}</Text>;
  if (!jobs) return <Spinner size="small" />;

  const now = new Date().toISOString().slice(0, 10);
  const siteUrl = context?.siteUrl || '';
  return (
    <Stack space="space.100">
      <Heading size="small">{fmt(t('clientMacro.heading'), { client })}</Heading>
      <Text>{t('clientMacro.intro')}</Text>
      <DynamicTable
        head={{
          cells: [
            { key: 'job', content: t('ledger.job') },
            { key: 'talent', content: t('ledger.talent') },
            { key: 'media', content: t('ledger.media') },
            { key: 'territory', content: t('ledger.territory') },
            { key: 'ends', content: t('ledger.ends') },
            { key: 'ai', content: `AI (${AI_STAGES.map((s) => t(`aiShort.${s}`)).join(' / ')})` },
          ],
        }}
        rows={jobs.map((j) => {
          const ended = takedownState(j, now) === 'open';
          return {
            key: j.issueId,
            cells: [
              { key: 'job', content: <Link href={`${siteUrl}/browse/${j.issueKey}`}>{j.issueKey}</Link> },
              { key: 'talent', content: j.request.talent || j.talentName || '' },
              { key: 'media', content: j.request.media.map((m) => t(`media.${m}`)).join(', ') },
              { key: 'territory', content: t(`territory.${j.request.territory}`) },
              {
                key: 'ends',
                content: ended ? (
                  <Lozenge appearance="removed">{fmt(t('clientMacro.ended'), { date: j.endDate })}</Lozenge>
                ) : j.request.termMonths === 0 ? (
                  t('term.0')
                ) : (
                  j.endDate
                ),
              },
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
            ],
          };
        })}
        emptyView={<Text>{t('clientMacro.none')}</Text>}
      />
      <Text>{t('macro.outside')}</Text>
    </Stack>
  );
}

const Config = () => (
  <>
    <Label>Client name (for example Northwind Foods)</Label>
    <Textfield name="client" />
  </>
);

ForgeReconciler.render(
  <React.StrictMode>
    <LocaleRoot>{() => <ClientLicences />}</LocaleRoot>
  </React.StrictMode>
);
ForgeReconciler.addConfig(<Config />);
