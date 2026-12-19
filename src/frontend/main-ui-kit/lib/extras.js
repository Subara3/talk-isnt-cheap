/**
 * extras.js — more pure rules for Talk Isn't Cheap, built on rights.js.
 *
 *   A. extraUse()            price a use the client asked for after the terms were agreed
 *   B. policyConflicts()     compare a job with the talent's standing AI policy
 *   C. takedownState()       what must happen after a licence has ended
 *   D. exclusivityClashes()  find exclusive licences this job would break
 *   E. licenceText()         a licence confirmation to send to the client
 *   F. RATE_CARD_PRESETS     example rates per currency
 *   G. renewalOffer()        price a renewal before a licence runs out
 *   H. termChanges()         what changed between two versions of the terms (history)
 *   I. talentStatement()     every licence of one voice, as a statement for the talent
 *
 * Like rights.js, nothing here talks to Forge or the network, so the same
 * rules run in the panel, in the backend (issue property and validator) and
 * in the unit tests.
 */
import { AI_STAGES, quote, endDate, daysUntil } from './rights.js';

// ---------------------------------------------------------------------------
// A. Extra use requested by the client
// ---------------------------------------------------------------------------

/**
 * Apply what the client's comments ask for to a request.
 * `signals` comes from uncoveredSignals() in rights.js; each signal id maps
 * to one change of the terms.
 *
 * @returns {object} a new request; the input is not changed
 */
export function expandRequest(req, signals) {
  const out = { ...req, media: [...(req.media || [])], ai: { ...(req.ai || {}) } };
  for (const s of signals || []) {
    switch (s.signal) {
      case 'tv':
      case 'radio':
      case 'ads':
      case 'streaming':
      case 'web':
        if (!out.media.includes(s.signal)) out.media.push(s.signal);
        break;
      case 'world':
        out.territory = 'world';
        break;
      case 'perpetual':
        out.termMonths = 0;
        break;
      case 'aiTraining':
        out.ai.training = 'allow';
        break;
      case 'aiGeneration':
      case 'aiLanguage':
        // A synthetic voice is only useful if the generated audio is used too.
        out.ai.generation = 'allow';
        out.ai.use = 'allow';
        break;
      default:
        break;
    }
  }
  return out;
}

/**
 * Price the extra use: the quote with the requested changes, minus the
 * current quote. Returns null when the comments ask for nothing new.
 *
 * `refused` lists the AI stages the client asked for but the talent refused
 * (on a linked job or in their standing policy). Those cannot be sold, so
 * they are left out of the price and listed separately.
 *
 * @returns {null|{expanded:object, current:number, expandedTotal:number,
 *   extra:number, currency:string, changes:string[], refused:string[]}}
 */
export function extraUse(req, signals, card, refusedStages = []) {
  if (!signals || signals.length === 0) return null;
  const expanded = expandRequest(req, signals);
  const refused = [];
  for (const stage of AI_STAGES) {
    if (refusedStages.includes(stage) && expanded.ai[stage] === 'allow' && req.ai?.[stage] !== 'allow') {
      expanded.ai[stage] = req.ai?.[stage] || 'unset';
      refused.push(stage);
    }
  }
  // Generated audio cannot be used if the voice may not be generated.
  if (refused.includes('generation') && expanded.ai.use === 'allow' && req.ai?.use !== 'allow') {
    expanded.ai.use = req.ai?.use || 'unset';
    if (!refused.includes('use')) refused.push('use');
  }
  const current = quote(req, card).total;
  const expandedTotal = quote(expanded, card).total;
  const changes = [...new Set(signals.map((s) => s.signal))].filter((id) => {
    if (id === 'aiTraining') return !refused.includes('training');
    if (id === 'aiGeneration' || id === 'aiLanguage') return !refused.includes('generation');
    return true;
  });
  return {
    expanded,
    current,
    expandedTotal,
    extra: expandedTotal - current,
    currency: card.currency,
    changes,
    refused,
  };
}

// ---------------------------------------------------------------------------
// B. The talent's standing AI policy
// ---------------------------------------------------------------------------

/** Values a policy can hold for each AI stage. */
export const POLICY_ANSWERS = ['ask', 'deny', 'allow'];

/** Key used to store and match a talent's policy: case and spaces ignored. */
export const talentKey = (name) =>
  String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

/** Find the policy for the talent named on a request. */
export function policyFor(req, policies) {
  const key = talentKey(req?.talent);
  if (!key) return null;
  return (policies || []).find((p) => talentKey(p.name) === key) || null;
}

/**
 * Stages where this job allows what the talent's standing policy refuses.
 * "Not asked yet" is not a conflict here: the policy simply answers it
 * (see the "Apply the talent's policy" button in the panel).
 *
 * @returns {{source:'policy', stage:string}[]}
 */
export function policyConflicts(req, policy) {
  if (!policy || !policy.ai) return [];
  return AI_STAGES.filter((s) => policy.ai[s] === 'deny' && req?.ai?.[s] === 'allow').map((stage) => ({
    source: 'policy',
    stage,
  }));
}

/** Fill the AI answers that are still "Not asked yet" from the policy. */
export function applyPolicy(req, policy) {
  if (!policy || !policy.ai) return req;
  const ai = { ...req.ai };
  for (const s of AI_STAGES) {
    if ((!ai[s] || ai[s] === 'unset') && (policy.ai[s] === 'deny' || policy.ai[s] === 'allow')) ai[s] = policy.ai[s];
  }
  return { ...req, ai };
}

// ---------------------------------------------------------------------------
// C. After a licence ends
// ---------------------------------------------------------------------------

/**
 * What is left to do for a recorded job whose licence has ended.
 *   'none'     - still running, perpetual, or not recorded
 *   'open'     - ended, and nobody has confirmed what happened to the recording
 *   'removed'  - the team confirmed the recording was taken down
 *   'renewed'  - the team agreed a renewal (the terms were reopened)
 */
export function takedownState(record, today) {
  if (!record || record.status !== 'granted' || !record.endDate) return record?.afterEnd?.state || 'none';
  if (record.afterEnd?.state) return record.afterEnd.state;
  return record.endDate < today ? 'open' : 'none';
}

// ---------------------------------------------------------------------------
// D. Exclusive licences held by other clients
// ---------------------------------------------------------------------------

/** Licence period of a request as [start, end] (end null = perpetual). */
function period(req) {
  if (!req?.startDate) return null;
  return [req.startDate, endDate(req.startDate, req.termMonths)];
}

/** Do two periods overlap? A missing end means "no end". */
function overlaps(a, b) {
  if (!a || !b) return true; // unknown dates: assume they overlap, to be safe
  const [aStart, aEnd] = a;
  const [bStart, bEnd] = b;
  return (!aEnd || bStart < aEnd) && (!bEnd || aStart < bEnd);
}

/**
 * Recorded exclusive licences of the same talent, for another client, that
 * share a medium with this job and run at the same time. Selling the same
 * voice into the same medium while one client holds exclusivity breaks that
 * client's contract.
 *
 * Also checks the other direction: when this job asks for exclusivity, any
 * running licence for another client in the same medium is listed.
 *
 * @param {object} req this job's request
 * @param {object[]} grants recorded jobs (status 'granted')
 * @param {string} issueKey this job's key, to skip itself
 * @returns {{issueKey:string, client:string, media:string[], endDate:string|null, theirs:boolean}[]}
 */
export function exclusivityClashes(req, grants, issueKey) {
  const name = talentKey(req?.talent);
  const media = new Set(req?.media || []);
  if (!name || media.size === 0) return [];
  const client = talentKey(req.client);
  const mine = period(req);
  const out = [];
  for (const g of grants || []) {
    if (!g || g.status !== 'granted' || g.issueKey === issueKey || !g.request) continue;
    if (talentKey(g.request.talent) !== name) continue;
    if (client && talentKey(g.request.client) === client) continue; // same client may extend
    if (!g.request.exclusive && !req.exclusive) continue;
    const shared = (g.request.media || []).filter((m) => media.has(m));
    if (!shared.length) continue;
    if (!overlaps(mine, period(g.request))) continue;
    out.push({
      issueKey: g.issueKey,
      client: g.request.client,
      media: shared,
      endDate: g.endDate || null,
      // true: the other client holds exclusivity; false: this job asks for it
      theirs: Boolean(g.request.exclusive),
    });
  }
  return out;
}

/**
 * The exclusivity check written to the issue property.
 *   ok       - no clash
 *   clash    - a clash, and no clearance recorded
 *   cleared  - a clash, and the user recorded written clearance from the
 *              client that holds exclusivity
 */
export function exclusiveCheck(req, clashes) {
  if (!clashes || clashes.length === 0) return 'ok';
  return req?.exclusiveCleared === true ? 'cleared' : 'clash';
}

// ---------------------------------------------------------------------------
// E. Licence confirmation for the client
// ---------------------------------------------------------------------------

const TEXT = {
  en: {
    title: 'Voice usage licence: confirmation',
    job: 'Work item',
    talent: 'Talent',
    client: 'Client',
    lines: 'Recorded lines',
    media: 'Licensed media',
    territory: 'Territory',
    term: 'Licence period',
    perpetual: 'Perpetual, from',
    to: 'to',
    exclusive: 'Exclusive',
    yes: 'Yes',
    no: 'No',
    ai: 'AI use of the voice',
    fee: 'Agreed fee',
    notIncluded:
      'Any use not listed above, including other media, a longer period, a wider territory, and AI uses marked "not permitted", needs a new written agreement.',
    media_: {
      internal: 'Internal use',
      game: 'Video game',
      web: 'Website / app',
      streaming: 'Video streaming',
      audiobook: 'Audiobook / audio drama',
      radio: 'Radio',
      tv: 'TV / broadcast',
      ads: 'Advertising',
    },
    territory_: { local: 'One country', region: 'A region (several countries)', world: 'Worldwide' },
    stage_: {
      training: 'Training an AI model on the voice',
      generation: 'Generating a synthetic voice',
      use: 'Using generated audio in a released work',
    },
    answer_: { allow: 'permitted (licensed)', deny: 'not permitted', unset: 'not agreed (not permitted)' },
  },
  ja: {
    title: '音声の使用許諾の確認書',
    job: '案件',
    talent: '出演者',
    client: '依頼主',
    lines: '収録セリフ数',
    media: '使用できる媒体',
    territory: '地域',
    term: '使用期間',
    perpetual: '無期限（開始日',
    to: '〜',
    exclusive: '独占',
    yes: 'あり',
    no: 'なし',
    ai: '声のAI利用',
    fee: '合意した金額',
    notIncluded:
      '上に書かれていない使い方（ほかの媒体、期間の延長、地域の拡大、「許可しない」としたAI利用を含む）には、新たに書面での合意が必要です。',
    media_: {
      internal: '社内利用',
      game: 'ゲーム',
      web: 'Webサイト・アプリ',
      streaming: '動画配信',
      audiobook: 'オーディオブック・ボイスドラマ',
      radio: 'ラジオ',
      tv: 'テレビ・放送',
      ads: '広告',
    },
    territory_: { local: '1か国', region: '複数の国（地域）', world: '全世界' },
    stage_: {
      training: '声でAIモデルを学習させること',
      generation: '合成音声を作ること',
      use: '生成した音声を公開作品で使うこと',
    },
    answer_: { allow: '許可（有償）', deny: '許可しない', unset: '未合意（許可しない）' },
  },
};

/**
 * Plain-text licence confirmation built only from the recorded terms.
 * @param {object} record stored job record
 * @param {'en'|'ja'} lang
 * @param {(n:number, currency:string)=>string} money formatter
 */
export function licenceText(record, lang, money) {
  const x = TEXT[lang] || TEXT.en;
  const r = record.request || {};
  const term =
    r.termMonths === 0
      ? `${x.perpetual} ${r.startDate}${lang === 'ja' ? '）' : ''}`
      : `${r.startDate} ${x.to} ${record.endDate || '—'}`;
  return [
    x.title,
    '',
    `${x.job}: ${record.issueKey} ${record.summary || ''}`.trim(),
    `${x.talent}: ${r.talent || '—'}`,
    `${x.client}: ${r.client || '—'}`,
    `${x.lines}: ${r.lines || 0}`,
    `${x.media}: ${(r.media || []).map((m) => x.media_[m] || m).join(', ')}`,
    `${x.territory}: ${x.territory_[r.territory] || '—'}`,
    `${x.term}: ${term}`,
    `${x.exclusive}: ${r.exclusive ? x.yes : x.no}`,
    `${x.ai}:`,
    ...AI_STAGES.map((s) => `  - ${x.stage_[s]}: ${x.answer_[r.ai?.[s] || 'unset']}`),
    `${x.fee}: ${money(record.quote?.total || 0, record.quote?.currency || 'USD')}`,
    '',
    x.notIncluded,
  ].join('\n');
}

/** Escape text for Confluence storage format (XHTML). */
const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** History actions as words, for the Confluence page (same as the panel's English labels). */
const HISTORY_EN = {"saved": "Draft saved", "granted": "Terms recorded", "reopened": "Terms reopened", "renewed": "Reopened for a renewal", "takedown": "Take-down confirmed", "withdrawn": "The talent withdrew AI consent", "withdrawalDone": "Client confirmed the AI use stopped"};

/** Page title for a job's licence page in Confluence. */
export function licencePageTitle(record) {
  const r = record?.request || {};
  return `Voice licence ${record?.issueKey || ''}: ${r.client || '—'} / ${r.talent || '—'}`.slice(0, 250);
}

/**
 * The licence as a Confluence page (storage format), in English then in
 * Japanese, built only from the recorded terms. `history` rows come from
 * the job record so the page also shows when the terms were agreed or changed.
 */
export function licencePageBody(record, money, issueUrl) {
  const section = (lang) => {
    const x = TEXT[lang] || TEXT.en;
    const r = record.request || {};
    const term =
      r.termMonths === 0
        ? `${x.perpetual} ${r.startDate}${lang === 'ja' ? '）' : ''}`
        : `${r.startDate} ${x.to} ${record.endDate || '—'}`;
    const rows = [
      [x.job, `<a href="${esc(issueUrl)}">${esc(record.issueKey)}</a> ${esc(record.summary || '')}`],
      [x.talent, esc(r.talent || '—')],
      [x.client, esc(r.client || '—')],
      [x.lines, esc(r.lines || 0)],
      [x.media, esc((r.media || []).map((m) => x.media_[m] || m).join(', '))],
      [x.territory, esc(x.territory_[r.territory] || '—')],
      [x.term, esc(term)],
      [x.exclusive, esc(r.exclusive ? x.yes : x.no)],
      ...AI_STAGES.map((s) => [`${x.ai}: ${x.stage_[s]}`, esc(x.answer_[r.ai?.[s] || 'unset'])]),
      [x.fee, esc(money(record.quote?.total || 0, record.quote?.currency || 'USD', lang))],
    ];
    return [
      `<h2>${esc(x.title)}</h2>`,
      '<table><tbody>',
      ...rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`),
      '</tbody></table>',
      `<p>${esc(x.notIncluded)}</p>`,
    ].join('');
  };
  const history = historyOf(record)
    .slice(-10)
    .map((h) => `<li>${esc((h.at || '').slice(0, 10))}: ${esc(HISTORY_EN[h.action] || h.action)}</li>`)
    .join('');
  return [
    section('en'),
    section('ja'),
    history ? `<h3>History / 履歴</h3><ul>${history}</ul>` : '',
    '<p><em>Published from Talk Isn\'t Cheap. The Jira work item is the record; publish again after the terms change.</em></p>',
  ].join('');
}

/**
 * The rate card for one talent: the agency's card, with the talent's own
 * session fee and fee per line when their policy sets them (in the agency's
 * currency). Everything else (media, term, territory, AI) stays the agency's.
 * @returns {object} card, with `talentRate` set to the talent's name when used
 */
export function cardFor(card, policies, talent) {
  if (!card) return card;
  const key = talentKey(talent);
  const p = key ? (policies || []).find((x) => talentKey(x.name) === key) : null;
  const r = p?.rates || {};
  const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (!ok(r.sessionBase) && !ok(r.perLine)) return card;
  return {
    ...card,
    sessionBase: ok(r.sessionBase) ? r.sessionBase : card.sessionBase,
    perLine: ok(r.perLine) ? r.perLine : card.perLine,
    talentRate: p.name,
  };
}

// ---------------------------------------------------------------------------
// F. Example rates per currency
// ---------------------------------------------------------------------------

/**
 * Starting points for the session fee and the fee per line in each currency.
 * The multipliers (media, term, territory, AI) do not depend on the currency.
 * These are examples so the demo makes sense, NOT industry rates.
 */
export const RATE_CARD_PRESETS = {
  USD: { sessionBase: 150, perLine: 4 },
  EUR: { sessionBase: 140, perLine: 4 },
  GBP: { sessionBase: 120, perLine: 3 },
  JPY: { sessionBase: 20000, perLine: 500 },
};

export const CURRENCIES = Object.keys(RATE_CARD_PRESETS);

// ---------------------------------------------------------------------------
// G. Renewal offer
// ---------------------------------------------------------------------------

/** Days before the end date from which a renewal is offered. */
export const RENEWAL_WINDOW_DAYS = 60;

const cents = (n) => Math.round(n * 100) / 100;
/** A renewal licenses the existing recording again: no new session fee. */
const renewalFee = (req, card) => {
  const q = quote(req, card);
  return cents(q.usage + q.ai);
};

/**
 * A renewal to offer the client before (or just after) a licence ends.
 *
 * The same terms again for the same length (a year when the original term
 * is unknown), starting when the licence ends, or today if it has already
 * ended. When the client's teams already use the recording outside the terms
 * (the signals from comments and the voice trail), a second, wider renewal
 * covers those uses too, still without the AI uses the talent refused.
 *
 * @param {object} record stored job record
 * @param {object} card rate card in force
 * @param {string} today YYYY-MM-DD
 * @param {object[]} signals uncovered uses (see uncoveredSignals)
 * @param {string[]} refusedStages AI stages the talent refused
 * @returns {null|{days:number, startDate:string, endDate:string|null, termMonths:number,
 *   fee:number, currency:string, wider:null|{fee:number, changes:string[], refused:string[]}}}
 */
export function renewalOffer(record, card, today, signals = [], refusedStages = []) {
  if (!record || record.status !== 'granted' || !record.endDate || !card) return null;
  const state = takedownState(record, today);
  if (state === 'removed' || state === 'renewed') return null;
  const days = daysUntil(record.endDate, today);
  if (days === null || days > RENEWAL_WINDOW_DAYS) return null;

  const r = record.request || {};
  const termMonths = r.termMonths || 12;
  const startDate = days >= 0 ? record.endDate : today;
  const renewal = { ...r, ai: { ...(r.ai || {}) }, termMonths, startDate };

  let wider = null;
  const ex = extraUse(renewal, signals, card, refusedStages);
  if (ex && ex.changes.length) {
    wider = { fee: renewalFee(ex.expanded, card), changes: ex.changes, refused: ex.refused };
  }
  return {
    days,
    startDate,
    endDate: endDate(startDate, termMonths),
    termMonths,
    fee: renewalFee(renewal, card),
    currency: card.currency,
    wider,
  };
}

/**
 * The renewal offer as a message to the client. `tr(key, values)` returns a
 * translated, filled-in string and `money(amount)` a formatted amount, so the
 * same text is built in the panel and in the Automation action.
 */
export function renewalLetter(record, offer, tr, money) {
  if (!record || !offer) return '';
  const lines = [
    tr('renewal.messageOpening', { client: record.request?.client || '' }).trim(),
    '',
    offer.days >= 0
      ? tr('renewal.messageEnds', { date: record.endDate, days: offer.days })
      : tr('renewal.messageEnded', { date: record.endDate }),
    '',
    tr('renewal.messageAsIs', {
      term: tr(`term.${offer.termMonths}`),
      start: offer.startDate,
      end: offer.endDate || '—',
      fee: money(offer.fee),
    }),
  ];
  if (offer.wider) {
    lines.push('', tr('renewal.messageWider', { fee: money(offer.wider.fee) }));
    lines.push(...offer.wider.changes.map((c) => `- ${tr(`signal.${c}`)}`));
    if (offer.wider.refused.length) {
      lines.push(tr('extra.messageRefused', { stages: offer.wider.refused.map((x) => tr(`aiShort.${x}`)).join(', ') }));
    }
  }
  lines.push('', tr('renewal.messageClosing'));
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// J. A talent withdraws AI consent
// ---------------------------------------------------------------------------

/** AI stages the new policy refuses that the previous one did not. */
export function withdrawnStages(previous, next) {
  return AI_STAGES.filter((s) => next?.ai?.[s] === 'deny' && previous?.ai?.[s] !== 'deny');
}

/**
 * Recorded jobs of this talent that still allow one of the withdrawn stages,
 * and are not closed (taken down). Each comes with the stages it allows.
 *
 * @returns {{job:object, stages:string[]}[]}
 */
export function withdrawalTargets(jobs, name, stages, today) {
  const key = talentKey(name);
  if (!key || !stages?.length) return [];
  return (jobs || [])
    .filter((j) => j.status === 'granted' && talentKey(j.request?.talent) === key)
    .filter((j) => takedownState(j, today) !== 'removed')
    .map((j) => ({ job: j, stages: stages.filter((s) => j.request?.ai?.[s] === 'allow') }))
    .filter((x) => x.stages.length);
}

/** Terms after the client confirmed the withdrawn uses stopped. */
export function applyWithdrawal(request, stages) {
  const ai = { ...(request?.ai || {}) };
  for (const s of stages || []) ai[s] = 'deny';
  return { ...request, ai };
}

// ---------------------------------------------------------------------------
// H. History of the terms
// ---------------------------------------------------------------------------

/** How many history entries a job keeps (oldest are dropped). */
export const HISTORY_LIMIT = 40;

const TERM_FIELDS = ['talent', 'client', 'lines', 'media', 'termMonths', 'startDate', 'territory', 'exclusive'];

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const sorted = (m) => (Array.isArray(m) ? [...m].sort() : m);

/**
 * The fields that differ between two versions of a request, AI answers
 * included (as `ai.<stage>`). A first save has no previous request: every
 * answered field counts as a change from nothing.
 *
 * @returns {{field:string, from:any, to:any}[]}
 */
export function termChanges(before, after) {
  const b = before || {};
  const a = after || {};
  const out = [];
  for (const f of TERM_FIELDS) {
    const from = f === 'media' ? sorted(b[f]) : b[f];
    const to = f === 'media' ? sorted(a[f]) : a[f];
    if (!same(from, to)) out.push({ field: f, from: from ?? null, to: to ?? null });
  }
  for (const s of AI_STAGES) {
    const from = b.ai?.[s] ?? null;
    const to = a.ai?.[s] ?? null;
    if (!same(from, to)) out.push({ field: `ai.${s}`, from, to });
  }
  return out;
}

/**
 * Append one entry to a record's history.
 * @param {object[]} history existing entries (oldest first)
 * @param {{action:string, at:string, by:string|null, changes?:object[]}} entry
 */
/**
 * The history of a record, with the first "terms recorded" entry added for
 * records saved before the history existed (they only have grantedAt).
 */
export function historyOf(record) {
  const list = record?.history || [];
  if (!record?.grantedAt || list.some((h) => h.action === 'granted')) return list;
  if (list.length && (list[0].at || '') < record.grantedAt) return list;
  return [{ action: 'granted', at: record.grantedAt, by: record.updatedBy || null, changes: [] }, ...list];
}

export function addHistory(history, entry) {
  const next = [...(history || []), { changes: [], ...entry }];
  return next.slice(-HISTORY_LIMIT);
}

// ---------------------------------------------------------------------------
// I. Statement for the talent
// ---------------------------------------------------------------------------

const STATEMENT = {
  en: {
    title: 'Where your voice is licensed',
    intro: (name, date) => `Statement for ${name}, as of ${date}.`,
    none: 'No recorded licences.',
    running: 'running',
    ended: 'ended, take-down not confirmed yet',
    removed: 'ended, taken down',
    renewed: 'ended, being renewed',
    until: 'until',
    perpetual: 'no end date',
    ai: 'AI',
    fee: 'Fee',
    footer: 'If you see a use you did not agree to, tell the agency: it can be checked against the recorded terms.',
  },
  ja: {
    title: 'あなたの声の使用許諾',
    intro: (name, date) => `${name} さんへの明細（${date} 時点）`,
    none: '記録された使用許諾はありません。',
    running: '使用中',
    ended: '期限切れ・取り下げ未確認',
    removed: '期限切れ・取り下げ済み',
    renewed: '期限切れ・更新の手続き中',
    until: 'まで',
    perpetual: '期限なし',
    ai: 'AI',
    fee: '報酬',
    footer: '同意していない使われ方を見つけたら事務所に知らせてください。記録された条件と照らし合わせます。',
  },
};

/** Recorded jobs of one talent (matched like the AI policy, by name). */
export function jobsOfTalent(jobs, name) {
  const key = talentKey(name);
  return (jobs || []).filter((j) => j.status === 'granted' && talentKey(j.request?.talent || j.talentName || '') === key);
}

/**
 * Every recorded licence of one voice, as plain text the agency can send to
 * the talent: who uses the voice, where, until when, and the AI answers.
 */
export function talentStatement(name, jobs, lang, money, today) {
  const x = STATEMENT[lang] || STATEMENT.en;
  const t = TEXT[lang] || TEXT.en;
  const mine = jobsOfTalent(jobs, name).sort((a, b) => (a.endDate || '9999') < (b.endDate || '9999') ? -1 : 1);
  const lines = [x.title, x.intro(name, today), ''];
  if (!mine.length) lines.push(x.none);
  for (const j of mine) {
    const r = j.request || {};
    const state = takedownState(j, today);
    const status = state === 'none' ? x.running : x[state === 'open' ? 'ended' : state];
    const end = r.termMonths === 0 ? x.perpetual : lang === 'ja' ? `${j.endDate} ${x.until}` : `${x.until} ${j.endDate}`;
    lines.push(`- ${r.client || '—'} (${j.issueKey}): ${(r.media || []).map((m) => t.media_[m] || m).join(', ')} · ${t.territory_[r.territory] || '—'} · ${end} · ${status}`);
    lines.push(`  ${x.ai}: ${AI_STAGES.map((s) => `${t.stage_[s]}: ${t.answer_[r.ai?.[s] || 'unset']}`).join(' / ')}`);
    lines.push(`  ${x.fee}: ${money(j.quote?.total || 0, j.quote?.currency || 'USD')}`);
  }
  lines.push('', x.footer);
  return lines.join('\n');
}
