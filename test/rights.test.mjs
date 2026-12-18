// Unit tests for the pure rules in src/frontend/main-ui-kit/lib/rights.js.
// Run with:  node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyRequest,
  missingFields,
  quote,
  endDate,
  daysUntil,
  termWarnings,
  uncoveredSignals,
  consentConflicts,
  similarJobs,
  DEFAULT_RATE_CARD,
} from '../src/frontend/main-ui-kit/lib/rights.js';

const filled = () => ({
  talent: 'Aoi Mori',
  client: 'Studio Kumo',
  lines: 100,
  media: ['game'],
  termMonths: 12,
  startDate: '2027-01-01',
  territory: 'local',
  exclusive: false,
  ai: { training: 'deny', generation: 'deny', use: 'deny' },
});

test('an empty request asks every question', () => {
  assert.deepEqual(missingFields(emptyRequest()), [
    'talent', 'client', 'lines', 'media', 'term', 'start', 'territory', 'exclusive',
    'ai.training', 'ai.generation', 'ai.use',
  ]);
});

test('a filled request has nothing missing; perpetual (0) counts as answered', () => {
  assert.deepEqual(missingFields(filled()), []);
  assert.deepEqual(missingFields({ ...filled(), termMonths: 0 }), []);
});

test('quote = session + usage + ai, and shows the flat per-line price', () => {
  const q = quote(filled());
  // session 150 + 4*100 = 550; usage 550*0.5*1*1*1 = 275
  assert.equal(q.session, 550);
  assert.equal(q.usage, 275);
  assert.equal(q.ai, 0);
  assert.equal(q.total, 825);
  assert.equal(q.flatPrice, 400);
  assert.equal(q.complete, true);
});

test('wider use and AI consent raise the price', () => {
  const r = { ...filled(), media: ['game', 'tv'], termMonths: 0, territory: 'world', exclusive: true,
    ai: { training: 'allow', generation: 'deny', use: 'deny' } };
  const q = quote(r);
  // usage 550 * 2.0 * 3 * 1.6 * 1.25 = 6600; ai 550*2 = 1100
  assert.equal(q.usage, 6600);
  assert.equal(q.ai, 1100);
  assert.equal(q.total, 550 + 6600 + 1100);
});

test('endDate and daysUntil', () => {
  assert.equal(endDate('2027-01-31', 12), '2028-01-31');
  assert.equal(endDate('2027-11-15', 6), '2028-05-15');
  assert.equal(endDate('2027-01-01', 0), null);
  assert.equal(daysUntil('2027-01-11', '2027-01-01'), 10);
  assert.equal(daysUntil('2026-12-31', '2027-01-01'), -1);
});

test('term warnings', () => {
  assert.deepEqual(termWarnings({ ...filled(), termMonths: 0, territory: 'world' }), ['buyout']);
  assert.deepEqual(
    termWarnings({ ...filled(), termMonths: 0, ai: { training: 'allow', generation: 'deny', use: 'allow' } }),
    ['aiPerpetual', 'aiUseWithoutGeneration']
  );
});

test('comments asking for uncovered uses are flagged (English and Japanese)', () => {
  const comments = [
    { content: 'Great takes! We would also like to air this as a TV spot next month.' },
    { content: 'ついでにこの声でAI音声を作って配信にも使いたいです' },
    { content: 'Thanks, files received.' },
  ];
  const found = uncoveredSignals(filled(), comments).map((f) => f.signal);
  assert.deepEqual(found.sort(), ['aiGeneration', 'streaming', 'tv'].sort());
});

test('covered uses are not flagged', () => {
  const r = { ...filled(), media: ['game', 'tv'] };
  assert.deepEqual(uncoveredSignals(r, [{ content: 'TV spot next month' }]), []);
});

test('a prior AI refusal on a linked job conflicts unless denied again', () => {
  const linked = [{ issueKey: 'VO-1', talentId: 'a1', request: { ai: { training: 'deny', generation: 'allow', use: 'allow' } } }];
  const req = { ...filled(), talentId: 'a1', ai: { training: 'unset', generation: 'allow', use: 'allow' } };
  assert.deepEqual(consentConflicts(req, linked), [{ issueKey: 'VO-1', stage: 'training' }]);
  assert.deepEqual(consentConflicts({ ...req, ai: { ...req.ai, training: 'deny' } }, linked), []);
  // A different talent is not a conflict.
  assert.deepEqual(consentConflicts({ ...req, talent: '', talentId: 'b2' }, linked), []);
  // Names win over assignee ids when both jobs have one.
  const named = [{ ...linked[0], request: { ...linked[0].request, talent: 'aoi mori ' } }];
  assert.deepEqual(consentConflicts({ ...req, talentId: 'zz' }, named), [{ issueKey: 'VO-1', stage: 'training' }]);
  assert.deepEqual(consentConflicts({ ...req, talent: 'Ren Kato' }, named), []);
});

test('similar jobs share a medium and give a median per-line price', () => {
  const past = [
    { issueKey: 'VO-1', request: { lines: 100, media: ['game'] }, quote: { total: 800 } },
    { issueKey: 'VO-2', request: { lines: 50, media: ['game', 'web'] }, quote: { total: 600 } },
    { issueKey: 'VO-3', request: { lines: 10, media: ['tv'] }, quote: { total: 900 } },
    { issueKey: 'VO-9', request: { lines: 100, media: ['game'] }, quote: { total: 1 } },
  ];
  const { matches, medianPerLine } = similarJobs(filled(), past, 'VO-9');
  assert.deepEqual(matches.map((m) => m.issueKey), ['VO-1', 'VO-2']);
  assert.equal(medianPerLine, 10); // (8 + 12) / 2
});

test('rate card defaults are complete for every option', () => {
  for (const m of ['internal', 'game', 'web', 'streaming', 'audiobook', 'radio', 'tv', 'ads']) {
    assert.equal(typeof DEFAULT_RATE_CARD.mediaWeight[m], 'number');
  }
});

// ---------------------------------------------------------------------------
// Issue property, consent check and delivery rule (shared with the validator)
// ---------------------------------------------------------------------------
import { consentCheck, deliveryBlocker, toProperty } from '../src/frontend/main-ui-kit/lib/property.js';

test('consent check: ok, conflict, reconfirmed', () => {
  const conflict = [{ issueKey: 'VO-1', stage: 'training' }];
  assert.equal(consentCheck({ reconsent: false }, []), 'ok');
  assert.equal(consentCheck({ reconsent: false }, conflict), 'conflict');
  assert.equal(consentCheck({ reconsent: true }, conflict), 'reconfirmed');
});

test('delivery is blocked until terms are recorded and consent is settled', () => {
  assert.equal(deliveryBlocker(null, 'ok'), 'noTerms');
  assert.equal(deliveryBlocker({ status: 'draft' }, 'ok'), 'notRecorded');
  assert.equal(deliveryBlocker({ status: 'granted' }, 'conflict'), 'consent');
  assert.equal(deliveryBlocker({ status: 'granted' }, 'reconfirmed'), null);
  assert.equal(deliveryBlocker({ status: 'granted' }, 'ok'), null);
});

test('issue property is flat and indexable', () => {
  const record = {
    status: 'granted',
    endDate: '2027-10-01',
    quote: { total: 1134, currency: 'USD' },
    request: {
      talent: 'Aoi Mori', client: 'Studio Kumo', media: ['game'], territory: 'world',
      termMonths: 12, startDate: '2026-10-01', exclusive: false,
      ai: { training: 'deny', generation: 'deny', use: 'allow' },
    },
  };
  const p = toProperty(record, 'ok');
  assert.equal(p.aiAllowed, 'yes');
  assert.equal(p.term, '12m');
  assert.equal(p.exclusive, 'no');
  assert.equal(p.ends, '2027-10-01');
  assert.equal(p.total, 1134);
  const perpetual = toProperty({ ...record, endDate: null, request: { ...record.request, termMonths: 0 } }, 'ok');
  assert.equal(perpetual.term, 'perpetual');
  assert.equal('ends' in perpetual, false);
});

test('the app\'s own notes are not read as client requests', () => {
  const req = { ...emptyRequest(), media: ['game'] };
  const notes = [{ content: "[Talk Isn't Cheap] Usage terms recorded. Media: TV, advertising. AI training refused." }];
  assert.equal(uncoveredSignals(req, notes).length, 0);
});
