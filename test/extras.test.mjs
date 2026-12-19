// Unit tests for src/frontend/main-ui-kit/lib/extras.js.
// Run with:  node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RATE_CARD, quote, uncoveredSignals } from '../src/frontend/main-ui-kit/lib/rights.js';
import {
  expandRequest,
  extraUse,
  policyFor,
  policyConflicts,
  applyPolicy,
  takedownState,
  exclusivityClashes,
  exclusiveCheck,
  licenceText,
  talentKey,
  RATE_CARD_PRESETS,
  renewalOffer,
  termChanges,
  addHistory,
  HISTORY_LIMIT,
  talentStatement,
  jobsOfTalent,
} from '../src/frontend/main-ui-kit/lib/extras.js';
import { deliveryBlocker, toProperty } from '../src/frontend/main-ui-kit/lib/property.js';

const base = () => ({
  talent: 'Aoi Mori',
  client: 'Northwind Foods',
  lines: 12,
  media: ['internal'],
  termMonths: 12,
  startDate: '2027-01-01',
  territory: 'local',
  exclusive: false,
  ai: { training: 'deny', generation: 'deny', use: 'deny' },
});

test('A: "just post it, boost it, use it abroad" adds media and territory and has a price', () => {
  const signals = uncoveredSignals(base(), [
    { content: 'Great reception! Can we also put it on YouTube?' },
    { content: 'Marketing wants to boost the post as an ad.' },
    { content: 'Our overseas branches would like to use it too.' },
  ]);
  const x = extraUse(base(), signals, DEFAULT_RATE_CARD);
  assert.deepEqual(x.expanded.media.sort(), ['ads', 'internal', 'streaming']);
  assert.equal(x.expanded.territory, 'world');
  assert.equal(x.current, quote(base(), DEFAULT_RATE_CARD).total);
  assert.ok(x.extra > 0);
  // The lines did not change: only the value of the job did.
  assert.equal(x.expanded.lines, 12);
});

test('A: AI uses refused by the talent are not priced, but listed', () => {
  const signals = uncoveredSignals(base(), [{ content: 'Could we make the fixes with an AI voice model instead?' }]);
  const x = extraUse(base(), signals, DEFAULT_RATE_CARD, ['generation']);
  assert.deepEqual(x.refused, ['generation', 'use']);
  assert.equal(x.expanded.ai.generation, 'deny');
  assert.equal(x.extra, 0);
});

test('A: an AI version in another language is a synthetic voice', () => {
  const signals = uncoveredSignals(base(), [{ content: 'We would like an English version made with AI dubbing.' }]);
  assert.ok(signals.some((s) => s.signal === 'aiLanguage'));
  assert.equal(expandRequest(base(), signals).ai.generation, 'allow');
});

test('A: nothing new asked means no extra use', () => {
  assert.equal(extraUse(base(), [], DEFAULT_RATE_CARD), null);
});

test('B: the standing policy is found by name, ignoring case and spaces', () => {
  const policies = [{ name: ' aoi  MORI ', ai: { training: 'deny', generation: 'deny', use: 'ask' } }];
  assert.ok(policyFor(base(), policies));
  assert.equal(talentKey(' Aoi  Mori '), 'aoi mori');
});

test('B: allowing what the policy refuses is a conflict; "not asked" is filled from the policy', () => {
  const policy = { name: 'Aoi Mori', ai: { training: 'deny', generation: 'allow', use: 'ask' } };
  const req = { ...base(), ai: { training: 'allow', generation: 'unset', use: 'unset' } };
  assert.deepEqual(policyConflicts(req, policy), [{ source: 'policy', stage: 'training' }]);
  assert.deepEqual(applyPolicy(req, policy).ai, { training: 'allow', generation: 'allow', use: 'unset' });
});

test('C: an ended licence stays open until the take-down or renewal is recorded', () => {
  const rec = { status: 'granted', endDate: '2026-12-03' };
  assert.equal(takedownState(rec, '2026-12-19'), 'open');
  assert.equal(takedownState(rec, '2026-11-01'), 'none');
  assert.equal(takedownState({ ...rec, afterEnd: { state: 'removed' } }, '2026-12-19'), 'removed');
  assert.equal(takedownState({ status: 'granted', endDate: null }, '2026-12-19'), 'none');
});

test('D: another client holding TV exclusivity blocks a TV job for the same voice', () => {
  const held = {
    issueKey: 'VA-6',
    status: 'granted',
    endDate: '2027-01-11',
    request: { ...base(), talent: 'Mika Sato', client: 'Blue Gate Agency', media: ['tv', 'ads'], exclusive: true, startDate: '2026-07-11', termMonths: 6 },
  };
  const req = { ...base(), talent: 'mika sato', client: 'Seaside Mart', media: ['tv'], startDate: '2026-12-20', termMonths: 6 };
  const clashes = exclusivityClashes(req, [held], 'VA-9');
  assert.equal(clashes.length, 1);
  assert.deepEqual(clashes[0].media, ['tv']);
  assert.equal(exclusiveCheck(req, clashes), 'clash');
  assert.equal(exclusiveCheck({ ...req, exclusiveCleared: true }, clashes), 'cleared');
  // After the exclusive licence ends there is no clash.
  assert.equal(exclusivityClashes({ ...req, startDate: '2027-02-01' }, [held], 'VA-9').length, 0);
  // A different medium does not clash.
  assert.equal(exclusivityClashes({ ...req, media: ['game'] }, [held], 'VA-9').length, 0);
  // The same client may extend its own campaign.
  assert.equal(exclusivityClashes({ ...req, client: 'Blue Gate Agency' }, [held], 'VA-9').length, 0);
});

test('D: an exclusivity clash blocks delivery and is written for JQL', () => {
  const rec = { status: 'granted', request: base(), quote: { total: 1, currency: 'USD' } };
  assert.equal(deliveryBlocker(rec, 'ok', 'clash'), 'exclusive');
  assert.equal(deliveryBlocker(rec, 'ok', 'cleared'), null);
  assert.equal(toProperty(rec, 'ok', 'clash').exclusiveCheck, 'clash');
  assert.equal(toProperty({ ...rec, afterEnd: { state: 'removed' } }, 'ok').afterEnd, 'removed');
});

test('E: the licence confirmation lists every term, in English and Japanese', () => {
  const rec = { issueKey: 'VA-1', summary: 'Demo', endDate: '2028-01-01', request: base(), quote: { total: 702, currency: 'USD' } };
  const money = (n, c) => `${n} ${c}`;
  const en = licenceText(rec, 'en', money);
  assert.match(en, /Training an AI model on the voice: not permitted/);
  assert.match(en, /2027-01-01 to 2028-01-01/);
  assert.match(en, /702 USD/);
  const ja = licenceText(rec, 'ja', money);
  assert.match(ja, /声でAIモデルを学習させること: 許可しない/);
});

test('F: every currency has example rates', () => {
  for (const c of ['USD', 'EUR', 'GBP', 'JPY']) assert.ok(RATE_CARD_PRESETS[c].sessionBase > 0);
});

test('G: a renewal is offered 60 days before the end, priced without a new session fee', () => {
  const req = { ...base(), media: ['internal'], termMonths: 12, startDate: '2026-02-01', territory: 'local', exclusive: false };
  const rec = { status: 'granted', endDate: '2027-02-01', request: req };
  assert.equal(renewalOffer(rec, DEFAULT_RATE_CARD, '2026-11-01'), null); // 92 days left: too early
  const offer = renewalOffer(rec, DEFAULT_RATE_CARD, '2026-12-19');
  assert.equal(offer.days, 44);
  assert.equal(offer.startDate, '2027-02-01');
  assert.equal(offer.endDate, '2028-02-01');
  const q = quote({ ...req, startDate: '2027-02-01' }, DEFAULT_RATE_CARD);
  assert.equal(offer.fee, Math.round((q.usage + q.ai) * 100) / 100);
  assert.ok(offer.fee < q.total);
  assert.equal(offer.wider, null);
});

test('G: an ended licence renews from today; a wider renewal covers uses already under way but not refused AI', () => {
  const req = { ...base(), media: ['internal'], termMonths: 12, startDate: '2025-12-04', territory: 'local', exclusive: false };
  const rec = { status: 'granted', endDate: '2026-12-04', request: req };
  const signals = uncoveredSignals(req, [{ content: 'Marketing will boost it as a paid ad, and make an AI voice version in Spanish.' }]);
  const offer = renewalOffer(rec, DEFAULT_RATE_CARD, '2026-12-19', signals, ['generation']);
  assert.equal(offer.days, -15);
  assert.equal(offer.startDate, '2026-12-19');
  assert.ok(offer.wider.fee > offer.fee);
  assert.ok(offer.wider.changes.includes('ads'));
  assert.ok(offer.wider.refused.includes('generation'));
  assert.equal(renewalOffer({ ...rec, afterEnd: { state: 'removed' } }, DEFAULT_RATE_CARD, '2026-12-19'), null);
});

test('H: termChanges lists changed terms and AI answers, ignoring media order', () => {
  const a = base();
  const b = { ...base(), media: ['internal', 'ads'], ai: { ...base().ai, generation: 'allow' } };
  const ch = termChanges(a, b);
  assert.deepEqual(ch.map((c) => c.field), ['media', 'ai.generation']);
  assert.deepEqual(ch[1], { field: 'ai.generation', from: 'deny', to: 'allow' });
  assert.deepEqual(termChanges(b, { ...b, media: ['ads', 'internal'] }), []);
  assert.ok(termChanges(null, a).length >= 8); // a first save counts every answered field
});

test('H: addHistory keeps the newest entries only', () => {
  let h = [];
  for (let i = 0; i < HISTORY_LIMIT + 5; i++) h = addHistory(h, { action: 'saved', at: String(i), by: null });
  assert.equal(h.length, HISTORY_LIMIT);
  assert.equal(h[0].at, '5');
  assert.deepEqual(h.at(-1).changes, []);
});

test('I: the talent statement lists every licence of that voice, matched by name', () => {
  const jobs = [
    { issueKey: 'VA-1', status: 'granted', endDate: '2027-01-01', quote: { total: 198, currency: 'USD' }, request: { ...base(), talent: 'Aoi Mori' } },
    { issueKey: 'VA-2', status: 'granted', endDate: '2026-12-01', quote: { total: 300, currency: 'USD' }, request: { ...base(), talent: ' aoi  mori ', client: 'Owl Radio', media: ['radio'] } },
    { issueKey: 'VA-3', status: 'granted', endDate: '2027-01-01', quote: { total: 50, currency: 'USD' }, request: { ...base(), talent: 'Mika Sato' } },
    { issueKey: 'VA-4', status: 'draft', endDate: null, request: { ...base(), talent: 'Aoi Mori' } },
  ];
  assert.deepEqual(jobsOfTalent(jobs, 'Aoi Mori').map((j) => j.issueKey), ['VA-1', 'VA-2']);
  const text = talentStatement('Aoi Mori', jobs, 'en', (n) => `$${n}`, '2026-12-19');
  assert.match(text, /Owl Radio \(VA-2\): Radio .*ended, take-down not confirmed yet/);
  assert.match(text, /Northwind Foods \(VA-1\): Internal use .*running/);
  assert.ok(!text.includes('VA-3'));
  assert.ok(text.indexOf('VA-2') < text.indexOf('VA-1')); // sorted by end date
});

test('renewalLetter: builds the offer text from the renewal', async () => {
  const { renewalLetter } = await import('../src/frontend/main-ui-kit/lib/extras.js');
  const tr = (k, v = {}) => `${k}${Object.keys(v).length ? JSON.stringify(v) : ''}`;
  const text = renewalLetter(
    { endDate: '2027-01-10', request: { client: 'Owl Radio' } },
    { days: 22, startDate: '2027-01-10', endDate: '2028-01-10', termMonths: 12, fee: 530, wider: null },
    tr,
    (a) => `$${a}`,
  );
  assert.match(text, /Owl Radio/);
  assert.match(text, /renewal.messageEnds/);
  assert.match(text, /\$530/);
  assert.match(text, /renewal.messageClosing$/);
  assert.equal(renewalLetter(null, null, tr, String), '');
});

test('withdrawal: finds the jobs that still allow a withdrawn stage', async () => {
  const { withdrawnStages, withdrawalTargets, applyWithdrawal } = await import('../src/frontend/main-ui-kit/lib/extras.js');
  const prev = { ai: { training: 'ask', generation: 'deny', use: 'allow' } };
  const next = { ai: { training: 'deny', generation: 'deny', use: 'deny' } };
  assert.deepEqual(withdrawnStages(prev, next), ['training', 'use']);
  assert.deepEqual(withdrawnStages(null, { ai: { training: 'deny' } }), ['training']);
  const jobs = [
    { issueId: '1', status: 'granted', request: { talent: 'Aoi Mori', ai: { training: 'allow', use: 'deny' } } },
    { issueId: '2', status: 'granted', request: { talent: 'aoi mori', ai: { training: 'deny', use: 'deny' } } },
    { issueId: '3', status: 'draft', request: { talent: 'Aoi Mori', ai: { training: 'allow' } } },
    { issueId: '4', status: 'granted', endDate: '2026-01-01', afterEnd: { state: 'removed' }, request: { talent: 'Aoi Mori', ai: { use: 'allow' } } },
    { issueId: '5', status: 'granted', request: { talent: 'Ken Sato', ai: { training: 'allow' } } },
  ];
  const t = withdrawalTargets(jobs, 'Aoi Mori', ['training', 'use'], '2026-12-19');
  assert.deepEqual(t.map((x) => [x.job.issueId, x.stages]), [['1', ['training']]]);
  assert.deepEqual(applyWithdrawal({ ai: { training: 'allow', use: 'allow' } }, ['training']).ai, { training: 'deny', use: 'allow' });
});

test('licence page: escapes the terms and includes both languages', async () => {
  const { licencePageTitle, licencePageBody } = await import('../src/frontend/main-ui-kit/lib/extras.js');
  const job = {
    issueKey: 'VA-10',
    summary: 'Onboarding <narration>',
    endDate: '2027-11-29',
    quote: { total: 1752, currency: 'USD' },
    history: [{ action: 'granted', at: '2026-12-19T04:32:00Z' }],
    request: { talent: 'Aoi Mori', client: 'Northwind & Co', lines: 40, media: ['internal'], territory: 'country', termMonths: 12, startDate: '2026-11-29', exclusive: false, ai: { training: 'deny' } },
  };
  assert.equal(licencePageTitle(job), 'Voice licence VA-10: Northwind & Co / Aoi Mori');
  const html = licencePageBody(job, (n, c) => `${c} ${n}`, 'https://x.atlassian.net/browse/VA-10');
  assert.match(html, /Northwind &amp; Co/);
  assert.match(html, /Onboarding &lt;narration&gt;/);
  assert.match(html, /USD 1752/);
  assert.match(html, /音声の使用許諾の確認書/);
  assert.match(html, /2026-12-19: Terms recorded/);
  assert.doesNotMatch(html, /<narration>/);
  const old = licencePageBody({ ...job, history: undefined, grantedAt: '2026-11-29T01:00:00Z' }, (n, c) => `${c} ${n}`, 'u');
  assert.match(old, /2026-11-29: Terms recorded/);
});

test('historyOf adds the first entry for records saved before the history', async () => {
  const { historyOf } = await import('../src/frontend/main-ui-kit/lib/extras.js');
  const r = { grantedAt: '2026-11-29T01:00:00Z', history: [{ action: 'licencePublished', at: '2026-12-19T10:00:00Z' }] };
  assert.deepEqual(historyOf(r).map((h) => h.action), ['granted', 'licencePublished']);
  const n = { grantedAt: '2026-12-01T00:00:00Z', history: [{ action: 'granted', at: '2026-12-01T00:00:00Z' }] };
  assert.equal(historyOf(n).length, 1);
  assert.deepEqual(historyOf({}), []);
});

test('cardFor uses the talent\'s own session fee and fee per line', async () => {
  const { cardFor } = await import('../src/frontend/main-ui-kit/lib/extras.js');
  const { DEFAULT_RATE_CARD, quote } = await import('../src/frontend/main-ui-kit/lib/rights.js');
  const policies = [{ name: 'Aoi Mori', rates: { sessionBase: 300, perLine: null } }, { name: 'Ken Hayashi', ai: {} }];
  const c = cardFor(DEFAULT_RATE_CARD, policies, ' aoi  mori ');
  assert.equal(c.sessionBase, 300);
  assert.equal(c.perLine, DEFAULT_RATE_CARD.perLine);
  assert.equal(c.talentRate, 'Aoi Mori');
  assert.equal(cardFor(DEFAULT_RATE_CARD, policies, 'Ken Hayashi'), DEFAULT_RATE_CARD);
  assert.equal(cardFor(DEFAULT_RATE_CARD, policies, ''), DEFAULT_RATE_CARD);
  const req = { lines: 10, media: ['web'], termMonths: 12, territory: 'local', ai: {} };
  assert.ok(quote(req, c).total > quote(req, DEFAULT_RATE_CARD).total);
});
