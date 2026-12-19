/**
 * Jira dashboard gadget: voice licences that need attention.
 *
 * The rights ledger is a page someone has to open. A dashboard is where a
 * team already looks every morning, so this gadget puts the few numbers that
 * cost money there: licences ending soon, licences that ended with nobody
 * confirming the take-down, and what the renewals due are worth.
 * It reads the same records as the ledger, limited to jobs the viewer can see.
 */
import React, { useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Box,
  DynamicTable,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  useProductContext,
  useTranslation,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { daysUntil } from './lib/rights';
import { renewalOffer, takedownState, cardFor } from './lib/extras';
import { LocaleRoot, fmt, formatMoney } from './lib/ui';

const statStyle = xcss({
  padding: 'space.100',
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderRadius: 'border.radius',
  minWidth: '120px',
});

const Stat = ({ label, value }) => (
  <Box xcss={statStyle}>
    <Stack space="space.050">
      <Text>{label}</Text>
      <Heading size="medium">{String(value)}</Heading>
    </Stack>
  </Box>
);

function Gadget() {
  const { ready, t, locale } = useTranslation();
  const context = useProductContext();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    invoke('listJobs').then(setData).catch((e) => setError(e.message));
  }, []);

  const derived = useMemo(() => {
    if (!data) return null;
    const now = new Date().toISOString().slice(0, 10);
    const rows = data.jobs
      .filter((j) => j.status === 'granted')
      .map((j) => ({ ...j, days: daysUntil(j.endDate, now), after: takedownState(j, now), renewal: renewalOffer(j, cardFor(data.rateCard, data.policies, j.request?.talent), now) }));
    const attention = rows
      .filter((j) => j.renewal || j.after === 'open')
      .sort((a, b) => (a.days ?? 9999) - (b.days ?? 9999));
    return {
      attention,
      ending: rows.filter((j) => j.days !== null && j.days >= 0 && j.days <= 60).length,
      endedOpen: rows.filter((j) => j.after === 'open').length,
      renewalValue: attention.reduce((sum, j) => sum + (j.renewal?.fee || 0), 0),
    };
  }, [data]);

  if (!ready) return <Spinner />;
  if (error) return <SectionMessage appearance="error" title={t('app.error')}><Text>{error}</Text></SectionMessage>;
  if (!derived) return <Spinner size="small" />;

  const currency = data.rateCard?.currency || 'USD';
  const siteUrl = context?.siteUrl || '';

  return (
    <Stack space="space.200">
      <Inline space="space.100" shouldWrap>
        <Stat label={t('gadget.ending')} value={derived.ending} />
        <Stat label={t('ledger.statEndedOpen')} value={derived.endedOpen} />
        <Stat label={t('renewal.stat')} value={formatMoney(derived.renewalValue, currency, locale)} />
      </Inline>
      <DynamicTable
        head={{
          cells: [
            { key: 'job', content: t('ledger.job') },
            { key: 'talent', content: t('ledger.talent') },
            { key: 'ends', content: t('ledger.ends') },
            { key: 'state', content: t('gadget.state') },
            { key: 'renewal', content: t('renewal.column') },
          ],
        }}
        rows={derived.attention.slice(0, 8).map((j) => ({
          key: j.issueId,
          cells: [
            { key: 'job', content: <Link href={`${siteUrl}/browse/${j.issueKey}`}>{j.issueKey}</Link> },
            { key: 'talent', content: j.talentName || j.request.talent || t('ledger.unassigned') },
            { key: 'ends', content: j.endDate },
            {
              key: 'state',
              content:
                j.after === 'open' ? (
                  <Lozenge appearance="removed">{t('takedown.stateOpen')}</Lozenge>
                ) : (
                  <Lozenge appearance="moved">{fmt(t('gadget.daysLeft'), { days: j.days })}</Lozenge>
                ),
            },
            { key: 'renewal', content: j.renewal ? formatMoney(j.renewal.fee, j.renewal.currency, locale) : '' },
          ],
        }))}
        emptyView={<Text>{t('gadget.none')}</Text>}
      />
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <LocaleRoot>{() => <Gadget />}</LocaleRoot>
  </React.StrictMode>
);
