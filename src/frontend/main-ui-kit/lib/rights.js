/**
 * rights.js — pure business logic for Talk Isn't Cheap.
 *
 * Nothing in this file talks to Forge, Jira or the network. Keeping it pure
 * means the same rules can be unit-tested with plain Node (see test/rights.test.mjs)
 * and reused by both the issue panel and the global "Rights ledger" page.
 *
 * Vocabulary used throughout the app:
 *   - "job"     : one voice request, represented by a Jira work item.
 *   - "usage"   : where/how long/where in the world the recording may be used.
 *   - "AI stage": the three separate consents asked for by performer unions and
 *                 guidelines: training a model, generating a synthetic voice,
 *                 and using generated audio in a released work.
 *   - "grant"   : a job whose usage terms were agreed and recorded in the ledger.
 */

// ---------------------------------------------------------------------------
// Option lists. The `value` is what we store; labels come from the locale files.
// ---------------------------------------------------------------------------

/** Media a recording can be used in. */
export const MEDIA = ['internal', 'game', 'web', 'streaming', 'audiobook', 'radio', 'tv', 'ads'];

/** Licence term in months. 0 means "perpetual" (no end date). */
export const TERMS = [6, 12, 36, 0];

/** Territories, from narrowest to widest. */
export const TERRITORIES = ['local', 'region', 'world'];

/** The three AI consent stages. */
export const AI_STAGES = ['training', 'generation', 'use'];

/**
 * Possible answers for each AI stage.
 *   unset : nobody has asked yet (blocks the quote)
 *   deny  : the talent refuses
 *   allow : the talent agrees, and an AI licence fee is charged
 */
export const AI_ANSWERS = ['unset', 'deny', 'allow'];

/**
 * Example rate card. Every number can be changed on the Settings tab of the
 * Rights ledger page; these are only starting points so the demo works.
 * They are NOT industry minimums.
 */
export const DEFAULT_RATE_CARD = {
  currency: 'USD',
  sessionBase: 150, // flat fee for opening a session
  perLine: 4, // fee per recorded line
  mediaWeight: {
    // multiplier of the session fee charged for each medium
    internal: 0,
    game: 0.5,
    web: 0.5,
    streaming: 0.5,
    audiobook: 0.3,
    radio: 0.8,
    tv: 1.5,
    ads: 1.0,
  },
  termFactor: { 6: 0.7, 12: 1, 36: 1.8, 0: 3 },
  territoryFactor: { local: 1, region: 1.3, world: 1.6 },
  exclusivityFactor: 1.25,
  aiWeight: { training: 2, generation: 3, use: 1.5 },
};

/** An empty usage request, used when a job has no saved data yet. */
export const emptyRequest = () => ({
  talent: '',
  client: '',
  lines: 0,
  media: [],
  termMonths: null,
  startDate: '',
  territory: null,
  exclusive: null,
  ai: { training: 'unset', generation: 'unset', use: 'unset' },
  // Set when the talent refused AI use on a linked job and the agency has
  // since obtained new written consent for this job.
  reconsent: false,
  // Set when another client holds exclusivity for this voice in the same
  // media and the agency has written clearance from that client.
  exclusiveCleared: false,
});

// ---------------------------------------------------------------------------
// Missing information
// ---------------------------------------------------------------------------

/**
 * List the questions that still need an answer before a fair price can be given.
 * Each entry is a translation key suffix; the UI turns it into a sentence.
 *
 * @param {object} req usage request
 * @returns {string[]} e.g. ['media', 'term', 'ai.training']
 */
export function missingFields(req) {
  const missing = [];
  if (!req.talent || !req.talent.trim()) missing.push('talent');
  if (!req.client || !req.client.trim()) missing.push('client');
  if (!req.lines || Number(req.lines) <= 0) missing.push('lines');
  if (!req.media || req.media.length === 0) missing.push('media');
  if (req.termMonths === null || req.termMonths === undefined) missing.push('term');
  if (!req.startDate) missing.push('start');
  if (!req.territory) missing.push('territory');
  if (req.exclusive === null || req.exclusive === undefined) missing.push('exclusive');
  for (const stage of AI_STAGES) {
    if (!req.ai || !req.ai[stage] || req.ai[stage] === 'unset') missing.push(`ai.${stage}`);
  }
  return missing;
}

// ---------------------------------------------------------------------------
// Quote
// ---------------------------------------------------------------------------

/** Round money to whole units; voice fees are not quoted in cents. */
const money = (n) => Math.round(n);

/**
 * Price a request: session fee + usage fee + AI licence fee.
 *
 * The usage fee grows with every medium, with the term, the territory and
 * exclusivity. This mirrors how voice-over work is priced in markets that use
 * a "session fee + usage" structure, instead of a flat per-line price that
 * ignores where the voice ends up.
 *
 * @param {object} req usage request
 * @param {object} card rate card (see DEFAULT_RATE_CARD)
 * @returns {{session:number, usage:number, ai:number, total:number,
 *            currency:string, complete:boolean, flatPrice:number}}
 *   `flatPrice` is what the same job costs if only the lines are counted,
 *   which is how under-priced work is usually quoted. The UI shows the gap.
 */
export function quote(req, card = DEFAULT_RATE_CARD) {
  const lines = Math.max(0, Number(req.lines) || 0);
  const session = card.sessionBase + card.perLine * lines;

  const mediaSum = (req.media || []).reduce((sum, m) => sum + (card.mediaWeight[m] ?? 0), 0);
  const term = card.termFactor[req.termMonths] ?? 1;
  const territory = card.territoryFactor[req.territory] ?? 1;
  const exclusive = req.exclusive ? card.exclusivityFactor : 1;
  const usage = session * mediaSum * term * territory * exclusive;

  // Each AI stage the talent allows is licensed separately.
  let ai = 0;
  for (const stage of AI_STAGES) {
    if (req.ai && req.ai[stage] === 'allow') ai += session * (card.aiWeight[stage] ?? 0);
  }

  return {
    session: money(session),
    usage: money(usage),
    ai: money(ai),
    total: money(session + usage + ai),
    currency: card.currency,
    complete: missingFields(req).length === 0,
    flatPrice: money(card.perLine * lines),
  };
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/**
 * End date of a licence, as YYYY-MM-DD, or null when perpetual or unknown.
 * @param {string} startDate YYYY-MM-DD
 * @param {number} termMonths 0 = perpetual
 */
export function endDate(startDate, termMonths) {
  if (!startDate || !termMonths) return null;
  const [y, m, d] = startDate.split('-').map(Number);
  // Date.UTC handles month overflow (e.g. month 14 -> next year).
  const end = new Date(Date.UTC(y, m - 1 + termMonths, d));
  return end.toISOString().slice(0, 10);
}

/**
 * Whole days from `today` until `date` (negative when already past).
 * @param {string} date YYYY-MM-DD
 * @param {string} today YYYY-MM-DD
 */
export function daysUntil(date, today) {
  if (!date) return null;
  const a = Date.parse(`${today}T00:00:00Z`);
  const b = Date.parse(`${date}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

// ---------------------------------------------------------------------------
// Risk warnings that need no external data
// ---------------------------------------------------------------------------

/**
 * Warnings about the terms themselves.
 * @returns {string[]} translation key suffixes
 */
export function termWarnings(req) {
  const w = [];
  const anyAiAllowed = AI_STAGES.some((s) => req.ai && req.ai[s] === 'allow');
  if (req.termMonths === 0 && req.territory === 'world') w.push('buyout');
  if (anyAiAllowed && req.termMonths === 0) w.push('aiPerpetual');
  if (req.ai && req.ai.use === 'allow' && req.ai.generation !== 'allow') w.push('aiUseWithoutGeneration');
  return w;
}

// ---------------------------------------------------------------------------
// Signals found in comments
// ---------------------------------------------------------------------------

/**
 * Words that show a client wants a use that may not be licensed.
 * Each signal maps to what it would require in the usage request.
 * English and Japanese are both matched because clients write in either.
 */
const SIGNALS = [
  { id: 'tv', re: /\b(tv|television|broadcast)\b|テレビ|放送/i, needs: { media: 'tv' } },
  { id: 'radio', re: /\bradio\b|ラジオ/i, needs: { media: 'radio' } },
  { id: 'ads', re: /\b(ads?|advert\w*|commercials?|promo\w*|boost\w*|sponsored)\b|広告|宣伝|ＣＭ|\bCM\b|ブースト/i, needs: { media: 'ads' } },
  { id: 'web', re: /\b(sns|social media|social|instagram|facebook|linkedin|our website|landing page)\b|SNS|インスタ|ホームページ|サイトに載せ/i, needs: { media: 'web' } },
  { id: 'streaming', re: /\b(youtube|tiktok|stream\w*)\b|配信/i, needs: { media: 'streaming' } },
  { id: 'world', re: /\b(worldwide|global|overseas|international)\b|海外|全世界/i, needs: { territory: 'world' } },
  { id: 'perpetual', re: /\b(perpetual\w*|forever|unlimited time|buy-?out)\b|無期限|永久|買い切り/i, needs: { termMonths: 0 } },
  { id: 'aiTraining', re: /\b(train(ing)?|dataset|fine-?tun\w*)\b|学習/i, needs: { ai: 'training' } },
  // A synthetic version of the voice speaking another language: the talent
  // never said those words, and may not be able to check them.
  { id: 'aiLanguage', re: /\b(ai[- ]?dub\w*|voice translation|(english|spanish|chinese|korean|french|german) version|other languages|localis\w*|localiz\w*)\b|英語版|多言語|AI吹き替え|翻訳音声/i, needs: { ai: 'generation' } },
  { id: 'aiGeneration', re: /\b(clon\w*|synthetic|tts|voice model|ai voice)\b|音声合成|クローン|AI音声|生成/i, needs: { ai: 'generation' } },
];

/** Does the request already cover what a signal needs? */
function covered(req, needs) {
  if (needs.media) return (req.media || []).includes(needs.media);
  if (needs.territory) return req.territory === needs.territory;
  if (needs.termMonths !== undefined) return req.termMonths === needs.termMonths;
  if (needs.ai) return req.ai && req.ai[needs.ai] === 'allow';
  return true;
}

/**
 * Find comments that ask for a use the request does not cover.
 *
 * @param {object} req usage request
 * @param {{content:string, createdAt?:string, webUrl?:string}[]} comments
 * @returns {{signal:string, excerpt:string, createdAt?:string, webUrl?:string}[]}
 */
export function uncoveredSignals(req, comments) {
  const found = [];
  for (const c of comments || []) {
    const text = (c.content || '').replace(/\s+/g, ' ');
    // Skip the app's own notes (record receipts, expiry reminders): they
    // repeat the agreed terms and must not be flagged as client requests.
    if (text.includes("[Talk Isn't Cheap]")) continue;
    for (const s of SIGNALS) {
      const m = text.match(s.re);
      if (m && !covered(req, s.needs)) {
        // Show a short window around the matched words so the user sees context.
        const at = Math.max(0, m.index - 40);
        const excerpt = (at > 0 ? '…' : '') + text.slice(at, m.index + m[0].length + 40).trim() + '…';
        found.push({ signal: s.id, excerpt, createdAt: c.createdAt, webUrl: c.webUrl });
      }
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Consent conflicts with linked jobs
// ---------------------------------------------------------------------------

/**
 * Compare this request with grants on linked jobs for the same talent.
 * If the talent refused an AI stage before and this request allows it (or has
 * not asked yet), the agency must re-confirm consent instead of assuming it.
 *
 * @param {object} req current request (talent name, or talentId = assignee)
 * @param {object[]} linkedGrants grants of linked work items
 * @returns {{issueKey:string, stage:string}[]}
 */
export function consentConflicts(req, linkedGrants) {
  const out = [];
  const name = (s) => (s || '').trim().toLowerCase();
  for (const g of linkedGrants || []) {
    if (!g || !g.request) continue;
    // Compare by the talent's name when both jobs have one; otherwise by assignee.
    if (name(req.talent) && name(g.request.talent)) {
      if (name(req.talent) !== name(g.request.talent)) continue;
    } else if (req.talentId && g.talentId && g.talentId !== req.talentId) continue;
    for (const stage of AI_STAGES) {
      if (g.request.ai && g.request.ai[stage] === 'deny' && req.ai && req.ai[stage] !== 'deny') {
        out.push({ issueKey: g.issueKey, stage });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Past jobs as pricing evidence
// ---------------------------------------------------------------------------

/**
 * Pick past grants that share at least one medium with this request and
 * summarise what was charged per line, so the quote can be compared with
 * the agency's own history.
 *
 * @returns {{matches:object[], medianPerLine:number|null}}
 */
export function similarJobs(req, pastGrants, currentIssueKey, currency) {
  const media = new Set(req.media || []);
  const matches = (pastGrants || []).filter(
    (g) =>
      g &&
      g.issueKey !== currentIssueKey &&
      g.quote &&
      // Prices in another currency cannot be compared.
      (!currency || !g.quote.currency || g.quote.currency === currency) &&
      g.request &&
      Number(g.request.lines) > 0 &&
      (media.size === 0 || (g.request.media || []).some((m) => media.has(m)))
  );
  const perLine = matches.map((g) => g.quote.total / Number(g.request.lines)).sort((a, b) => a - b);
  let medianPerLine = null;
  if (perLine.length) {
    const mid = Math.floor(perLine.length / 2);
    medianPerLine = perLine.length % 2 ? perLine[mid] : (perLine[mid - 1] + perLine[mid]) / 2;
  }
  return { matches, medianPerLine };
}
