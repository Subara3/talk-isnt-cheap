/**
 * Sidebar summary (jira:issueContext), shown on every work item.
 *
 * The full panel has to be opened from the work item's Apps button; this
 * short summary is always there, so nobody misses that a job is not ready to
 * deliver. It shows the delivery check (the same rule as the workflow
 * validator) and the key recorded terms.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
  useTranslation,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { AI_STAGES } from './lib/rights';
import { takedownState } from './lib/extras';
import { LocaleRoot, fmt, formatMoney } from './lib/ui';

const aiAppearance = (v) => (v === 'allow' ? 'moved' : v === 'deny' ? 'removed' : 'default');

function Summary() {
  const { ready, t, locale } = useTranslation();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    invoke('getSummary').then(setData).catch((e) => setError(e.message));
  }, []);

  if (!ready) return <Spinner />;
  if (error) return <Text>{error}</Text>;
  if (!data) return <Spinner size="small" />;

  const { job, blocker, conflicts } = data;
  const r = job?.request;

  const afterEnd = takedownState(job, new Date().toISOString().slice(0, 10));

  return (
    <Stack space="space.100">
      {afterEnd === 'open' ? (
        <SectionMessage appearance="error" title={fmt(t('takedown.title'), { date: job.endDate })}>
          <Text>{t('takedown.stateOpen')}</Text>
        </SectionMessage>
      ) : afterEnd === 'removed' ? (
        <SectionMessage appearance="success" title={t('takedown.removedTitle')}>
          <Text>{fmt(t('takedown.removedBody'), { date: (job.afterEnd?.at || '').slice(0, 10) })}</Text>
        </SectionMessage>
      ) : blocker ? (
        <SectionMessage appearance="warning" title={t('delivery.blockedTitle')}>
          <Text>{t(`delivery.${blocker}`)}</Text>
        </SectionMessage>
      ) : (
        <SectionMessage appearance="success" title={t('delivery.readyTitle')}>
          <Text>{t('delivery.ready')}</Text>
        </SectionMessage>
      )}

      {r && (
        <Stack space="space.050">
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={job.status === 'granted' ? 'success' : 'default'}>
              {t(job.status === 'granted' ? 'status.granted' : 'status.draft')}
            </Lozenge>
            <Text>
              <Strong>{r.talent || '—'}</Strong> · {r.client || '—'}
            </Text>
          </Inline>
          <Text>
            {t('ledger.ends')}: {job.endDate || (r.termMonths === 0 ? t('ledger.perpetual') : '—')}
            {' · '}
            {t('ledger.total')}: {formatMoney(job.quote.total, job.quote.currency, locale)}
          </Text>
          <Inline space="space.050" shouldWrap>
            {AI_STAGES.map((s) => (
              <Lozenge key={s} appearance={aiAppearance(r.ai[s])}>
                {`${t(`aiShort.${s}`)}: ${t(`ai.${r.ai[s]}`)}`}
              </Lozenge>
            ))}
          </Inline>
          {conflicts.length > 0 && (
            <Text>
              {fmt(t('summary.conflicts'), { keys: [...new Set(conflicts.map((c) => c.issueKey || t('summary.policy')))].join(', ') })}
            </Text>
          )}
        </Stack>
      )}
      <Text>{t('summary.openPanel')}</Text>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <LocaleRoot>{() => <Summary />}</LocaleRoot>
  </React.StrictMode>
);
