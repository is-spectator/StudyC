import { z } from 'zod';
import type { Db } from '../db/db.js';
import { StudyInputError } from './study-data.js';
import { requireActiveUser } from './identity.js';

const uuid = z.uuid().transform(value => value.toLowerCase());
export const reviewCenterQuery = z.object({
  filter: z.enum(['actionable', 'all', 'resumable']).default('actionable'),
  limit: z.string().regex(/^[1-9]\d?$/).transform(Number).pipe(z.number().max(50)).default(12),
  cursor: z.string().min(1).max(1024).optional(),
}).strict();
const cursorSchema = z.object({user: uuid, filter: z.enum(['actionable', 'all', 'resumable']), id: uuid}).strict();
type Filter = z.infer<typeof reviewCenterQuery>['filter'];
type Counts = {card_count: number; new_count: number; due_count: number; scheduled_count: number; next_due_at: Date | string | null};
type DeckRow = Counts & {deck_id: string; study_set_id: string; study_set_title: string; title: string; last_reviewed_at: Date | string | null;
  session_id: string | null; next_index: number | null; snapshot_count: number | null; remaining_count: number | null};
const ratings = ['again', 'hard', 'good', 'easy'] as const;
const iso = (value: Date | string | null) => value === null ? null : new Date(value).toISOString();
const invalidCursor = () => new StudyInputError('复习列表或筛选条件已经变化，请重新读取。');

// Decks and cards currently have physical deletion only. Joining their live rows
// and the set lifecycle excludes removed resources and their historical actions.
// Keep all joins owner/set/deck scoped, even where an ID is globally unique.
const base = `WITH visible_decks AS (
 SELECT d.id AS deck_id,d.user_id,d.study_set_id,s.title AS study_set_title,d.title,d.created_at
 FROM study_flashcard_decks d JOIN study_sets s ON s.id=d.study_set_id AND s.user_id=d.user_id
 WHERE d.user_id=$1 AND NOT EXISTS(SELECT 1 FROM study_set_lifecycle l WHERE l.user_id=d.user_id AND l.study_set_id=d.study_set_id AND l.deleted_at IS NOT NULL)
), live_cards AS (
 SELECT c.id,c.user_id,c.study_set_id,c.deck_id,c.version,sc.card_version,sc.due_at
 FROM study_flashcards c JOIN visible_decks d ON d.deck_id=c.deck_id AND d.user_id=c.user_id AND d.study_set_id=c.study_set_id
 LEFT JOIN study_flashcard_schedules sc ON sc.card_id=c.id AND sc.user_id=c.user_id
), counts AS (
 SELECT d.deck_id,count(c.id)::integer AS card_count,
 count(c.id) FILTER(WHERE c.card_version IS DISTINCT FROM c.version)::integer AS new_count,
 count(c.id) FILTER(WHERE c.card_version=c.version AND c.due_at<=$2::timestamptz)::integer AS due_count,
 count(c.id) FILTER(WHERE c.card_version=c.version AND c.due_at>$2::timestamptz)::integer AS scheduled_count,
 min(c.due_at) FILTER(WHERE c.card_version=c.version AND c.due_at>$2::timestamptz) AS next_due_at
 FROM visible_decks d LEFT JOIN live_cards c ON c.deck_id=d.deck_id GROUP BY d.deck_id
), actual_reviews AS (
 SELECT r.deck_id,a.outcome->>'appliedRating' AS rating,(a.outcome->>'occurredAt')::timestamptz AS occurred_at
 FROM study_spaced_review_actions a JOIN study_spaced_review_sessions r ON r.id=a.session_id AND r.user_id=a.user_id
 JOIN live_cards c ON c.id::text=a.outcome->>'cardId' AND c.user_id=r.user_id AND c.study_set_id=r.study_set_id AND c.deck_id=r.deck_id
 WHERE r.user_id=$1 AND a.outcome->>'kind'='reviewed' AND a.outcome->>'appliedRating' IN ('again','hard','good','easy')
), resumable AS (
 SELECT DISTINCT ON(r.deck_id) r.deck_id,r.id AS session_id,(r.data->>'nextIndex')::integer AS next_index,
 jsonb_array_length(r.data->'cards') AS snapshot_count,pending.remaining_count
 FROM study_spaced_review_sessions r JOIN visible_decks d ON d.deck_id=r.deck_id AND d.user_id=r.user_id AND d.study_set_id=r.study_set_id
 CROSS JOIN LATERAL(SELECT count(*)::integer AS remaining_count FROM jsonb_array_elements(r.data->'cards') WITH ORDINALITY item(card,position)
 JOIN live_cards c ON c.id::text=item.card->>'id' AND c.deck_id=r.deck_id AND c.user_id=r.user_id AND c.study_set_id=r.study_set_id
 WHERE item.position>(r.data->>'nextIndex')::integer) pending
 WHERE r.user_id=$1 AND r.data->>'status'='in_progress' AND pending.remaining_count>0
 ORDER BY r.deck_id,r.created_at DESC,r.id DESC
)`;

export class ReviewCenterService {
  constructor(private db: Db, private clock = () => new Date(), private enabled = () => process.env.STUDYC_SRS_ENABLED !== 'false') {}

  async summary(user: string) {
    return this.db.tx(async q => {
      await requireActiveUser(q, user);
      const now = this.clock(), start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 6));
      const [totals] = await q.query<Counts & {study_set_count: number; deck_count: number; resumable_deck_count: number}>(`${base}
        SELECT count(DISTINCT d.study_set_id)::integer AS study_set_count,count(d.deck_id)::integer AS deck_count,
        coalesce(sum(c.card_count),0)::integer AS card_count,coalesce(sum(c.new_count),0)::integer AS new_count,
        coalesce(sum(c.due_count),0)::integer AS due_count,coalesce(sum(c.scheduled_count),0)::integer AS scheduled_count,
        min(c.next_due_at) AS next_due_at,(SELECT count(*)::integer FROM resumable) AS resumable_deck_count
        FROM visible_decks d JOIN counts c ON c.deck_id=d.deck_id`, [user, now.toISOString()]);
      const rows = await q.query<{day: string; rating: typeof ratings[number]; count: number}>(`${base}
        SELECT (occurred_at AT TIME ZONE 'UTC')::date::text AS day,rating,count(*)::integer AS count
        FROM actual_reviews WHERE occurred_at>=$3::timestamptz AND occurred_at<=$2::timestamptz GROUP BY day,rating`, [user, now.toISOString(), start.toISOString()]);
      const days = Array.from({length: 7}, (_, index) => ({date: new Date(start.getTime() + index * 86400000).toISOString().slice(0, 10), count: 0}));
      const byRating = {again: 0, hard: 0, good: 0, easy: 0};
      for (const row of rows) {const day = days.find(item => item.date === row.day); if (day) {day.count += row.count; byRating[row.rating] += row.count;}}
      return {
        enabled: this.enabled(), serverNow: now.toISOString(), scope: 'visible_account' as const,
        totals: {studySetCount: totals!.study_set_count, deckCount: totals!.deck_count, cardCount: totals!.card_count,
          newCount: totals!.new_count, dueCount: totals!.due_count, scheduledCount: totals!.scheduled_count,
          nextDueAt: iso(totals!.next_due_at), resumableDeckCount: totals!.resumable_deck_count},
        recent: {windowStart: start.toISOString(), windowEnd: now.toISOString(), totalReviews: days.reduce((sum, day) => sum + day.count, 0),
          ratings: byRating, activeDays: days.filter(day => day.count > 0).length, days},
      };
    });
  }

  private cursor(user: string, filter: Filter, raw?: string): string | null {
    if (!raw) return null;
    try {
      if (!/^[A-Za-z0-9_-]+$/.test(raw)) throw invalidCursor();
      const bytes = Buffer.from(raw, 'base64url'); if (bytes.toString('base64url') !== raw) throw invalidCursor();
      const cursor = cursorSchema.parse(JSON.parse(bytes.toString('utf8')));
      if (cursor.user !== user || cursor.filter !== filter) throw invalidCursor();
      return cursor.id;
    } catch { throw invalidCursor(); }
  }

  async decks(user: string, raw: unknown = {}) {
    const input = reviewCenterQuery.parse(raw), anchor = this.cursor(user, input.filter, input.cursor);
    return this.db.tx(async q => {
      await requireActiveUser(q, user);
      const now = this.clock();
      if (anchor && !(await q.query(`${base} SELECT 1 FROM visible_decks WHERE deck_id=$3`, [user, now.toISOString(), anchor])).length) throw invalidCursor();
      const rows = await q.query<DeckRow>(`${base}
        SELECT d.*,c.*,r.session_id,r.next_index,r.snapshot_count,r.remaining_count,
        (SELECT max(a.occurred_at) FROM actual_reviews a WHERE a.deck_id=d.deck_id AND a.occurred_at<=$2::timestamptz) AS last_reviewed_at
        FROM visible_decks d JOIN counts c ON c.deck_id=d.deck_id LEFT JOIN resumable r ON r.deck_id=d.deck_id
        WHERE ($3::text='all' OR $3::text='actionable' AND c.new_count+c.due_count>0 OR $3::text='resumable' AND r.session_id IS NOT NULL)
        AND ($4::uuid IS NULL OR (d.created_at,d.deck_id)<(SELECT created_at,deck_id FROM visible_decks WHERE deck_id=$4))
        ORDER BY d.created_at DESC,d.deck_id DESC LIMIT $5`, [user, now.toISOString(), input.filter, anchor, input.limit + 1]);
      const page = rows.slice(0, input.limit);
      return {enabled: this.enabled(), serverNow: now.toISOString(), items: page.map(row => ({studySetId: row.study_set_id, studySetTitle: row.study_set_title,
        deckId: row.deck_id, title: row.title, cardCount: row.card_count, newCount: row.new_count, dueCount: row.due_count,
        scheduledCount: row.scheduled_count, nextDueAt: iso(row.next_due_at), lastReviewedAt: iso(row.last_reviewed_at),
        resume: row.session_id ? {sessionId: row.session_id, nextIndex: row.next_index!, total: row.snapshot_count!, remainingCount: row.remaining_count!} : null})),
        nextCursor: rows.length > input.limit ? Buffer.from(JSON.stringify({user, filter: input.filter, id: page.at(-1)!.deck_id})).toString('base64url') : null};
    });
  }
}
