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
import { allJobs, putJob } from './store';
import { addNote } from './sync';
import { daysUntil } from './frontend/main-ui-kit/lib/rights';

const REMIND_DAYS = 30;

export async function run() {
  const today = new Date().toISOString().slice(0, 10);
  const jobs = await allJobs();
  let reminded = 0;

  for (const job of jobs) {
    if (job.status !== 'granted' || !job.endDate) continue; // drafts and perpetual licences
    if (job.remindedFor === job.endDate) continue; // already reminded for this end date
    const days = daysUntil(job.endDate, today);
    if (days === null || days > REMIND_DAYS) continue;

    const who = job.request?.talent || 'the talent';
    const client = job.request?.client || 'the client';
    await addNote(job.issueId, [
      days < 0
        ? `The usage licence for ${who}'s recording (${client}) ended on ${job.endDate}.`
        : `The usage licence for ${who}'s recording (${client}) ends on ${job.endDate}, in ${days} days.`,
      'Agree a renewal with the client, or confirm that the recording has been taken down.',
    ]);
    await putJob({ ...job, remindedFor: job.endDate });
    reminded += 1;
  }

  console.log(`Expiry check: ${jobs.length} jobs, ${reminded} reminders posted.`);
  return reminded;
}
