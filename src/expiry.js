/**
 * Daily scheduled trigger: remind the team before a usage licence ends.
 *
 * For every recorded job whose licence ends within REMIND_DAYS (or has
 * already ended), the app posts one note on the work item. The note is posted
 * once per end date: if the terms are renegotiated and the end date changes,
 * a new reminder will follow.
 *
 * Runs without a user, so it only reads the app's own records and writes the
 * app's own notes.
 */
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { allJobs, putJob, getRateCard, allPolicies, JOB_PREFIX } from './store';
import { addNote } from './sync';
import { daysUntil } from './frontend/main-ui-kit/lib/rights';
import { takedownState, renewalOffer, cardFor } from './frontend/main-ui-kit/lib/extras';

const REMIND_DAYS = 30;

/**
 * Two notes per end date at most:
 *   - "ends soon", once, when the end date is within REMIND_DAYS;
 *   - "has ended", once, after the end date, until someone confirms in the
 *     panel that the recording was taken down or the licence was renewed.
 * `remindedFor` remembers the last note: the end date, or "<end date>:ended".
 */
export async function run() {
  const today = new Date().toISOString().slice(0, 10);
  const [jobs, card, policies] = await Promise.all([allJobs().then(dropDeleted), getRateCard(), allPolicies()]);
  let reminded = 0;

  for (const job of jobs) {
    if (job.status !== 'granted' || !job.endDate) continue; // drafts and perpetual licences
    const days = daysUntil(job.endDate, today);
    if (days === null || days > REMIND_DAYS) continue;

    const who = job.request?.talent || 'the talent';
    const client = job.request?.client || 'the client';
    const ended = days < 0;
    const mark = ended ? `${job.endDate}:ended` : job.endDate;
    if (job.remindedFor === mark) continue; // this note was already posted
    if (!ended && job.remindedFor === `${job.endDate}:ended`) continue;
    if (ended && takedownState(job, today) !== 'open') continue; // already handled

    // The same renewal the panel offers (same terms, no new session fee).
    const offer = renewalOffer(job, cardFor(card, policies, job.request?.talent), today);
    const renewalLine = offer
      ? `Renewal on the same terms for ${offer.termMonths} months: ${offer.fee.toFixed(2)} ${offer.currency}. The panel has the offer ready to send.`
      : null;

    await addNote(
      job.issueId,
      (ended
        ? [
            `The usage licence for ${who}'s recording (${client}) ended on ${job.endDate}.`,
            'Ask the client to take the recording down, or agree a renewal. Then record what happened in the Talk Isn\'t Cheap panel: until then this job stays open in the rights ledger.',
          ]
        : [
            `The usage licence for ${who}'s recording (${client}) ends on ${job.endDate}, in ${days} days.`,
            'Agree a renewal with the client, or confirm that the recording will be taken down.',
          ]
      ).concat(renewalLine ? [renewalLine] : [])
    );
    await putJob({ ...job, remindedFor: mark });
    reminded += 1;
  }

  console.log(`Expiry check: ${jobs.length} jobs, ${reminded} reminders posted.`);
  return reminded;
}

/**
 * Forget records whose work item was deleted (or whose project was moved to
 * the trash), so they no longer count as exclusive licences or refusals.
 * Only a 404 removes a record: any other error keeps it.
 */
async function dropDeleted(jobs) {
  const kept = [];
  for (const job of jobs) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${job.issueId}?fields=summary`);
    if (res.status === 404) {
      await kvs.delete(`${JOB_PREFIX}${job.issueId}`);
      console.log(`Removed the record of deleted work item ${job.issueKey}.`);
    } else {
      kept.push(job);
    }
  }
  return kept;
}
