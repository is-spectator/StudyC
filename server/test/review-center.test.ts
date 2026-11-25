import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/db.js';
import { createApp } from '../src/api/app.js';
import { registerReviewCenterRoutes } from '../src/api/review-center.js';
import { ReviewCenterService } from '../src/services/review-center.js';
import { FlashcardService } from '../src/services/flashcards.js';
import { SpacedReviewService } from '../src/services/spaced-review.js';
import { createStudySet } from '../src/services/study-data.js';
import { openTestDb } from './database.js';

describe('account review center from live SRS data', () => {
  let db: Db, user: string, other: string, set: string, now: Date;
  let cards: FlashcardService, spaced: SpacedReviewService, center: ReviewCenterService;
  beforeAll(async () => { db = await openTestDb(); }, 30000);
  afterAll(async () => { await db?.close(); });
  beforeEach(async () => {
    await db.query('DELETE FROM users');
    const users = await db.query<{id: string}>('INSERT INTO users DEFAULT VALUES RETURNING id'); user = users[0]!.id;
    other = (await db.query<{id: string}>('INSERT INTO users DEFAULT VALUES RETURNING id'))[0]!.id;
    now = new Date('2026-11-25T12:00:00.000Z');
    set = (await createStudySet(db, user, {clientRequestId: randomUUID(), title: '数学'})).studySet.id;
    cards = new FlashcardService(db); spaced = new SpacedReviewService(db, () => new Date(now));
    center = new ReviewCenterService(db, () => new Date(now));
  });
  const newDeck = async (setId = set, owner = user, title = '复习卡组') => (await cards.create(owner, setId, {clientRequestId: randomUUID(), title})).deck;
  const add = async (deck: {id: string; studySetId: string}, owner = user) => (await cards.addCard(owner, deck.studySetId, deck.id, {clientRequestId: randomUUID(), front: '问题', back: '回答'})).card;
  const start = async (deck: {id: string; studySetId: string}) => (await spaced.start(user, deck.studySetId, deck.id, {clientRequestId: randomUUID()})).session;
  const rate = async (session: any, rating: 'again'|'hard'|'good'|'easy' = 'good', action = 'rate') => spaced.act(user, session.studySetId, session.deckId, session.id,
    {clientRequestId: randomUUID(), version: session.version, position: session.nextIndex, cardId: session.cards[session.nextIndex].id, action, ...(action === 'rate' ? {rating} : {})});

  it('returns complete empty totals and seven UTC dates without creating schedules, sessions or actions', async () => {
    const value = await center.summary(user);
    expect(value.totals).toEqual({studySetCount: 0, deckCount: 0, cardCount: 0, newCount: 0, dueCount: 0, scheduledCount: 0, nextDueAt: null, resumableDeckCount: 0});
    expect(value.recent).toMatchObject({totalReviews: 0, activeDays: 0, windowStart: '2026-11-19T00:00:00.000Z', windowEnd: now.toISOString()});
    expect(value.recent.days.map(day => day.date)).toEqual(['2026-11-19','2026-11-20','2026-11-21','2026-11-22','2026-11-23','2026-11-24','2026-11-25']);
    expect(await center.decks(user)).toMatchObject({items: [], nextCursor: null});
    for (const table of ['study_flashcard_schedules', 'study_spaced_review_sessions', 'study_spaced_review_actions']) expect(await db.query(`SELECT * FROM ${table}`)).toEqual([]);
  });

  it('aggregates all visible study sets and separates exact due, new versions and future schedules', async () => {
    const a = await newDeck(), first = await add(a); await add(a);
    let session = await start(a); session = (await rate(session, 'again')).session; await rate(session, 'good');
    const secondSet = (await createStudySet(db, user, {clientRequestId: randomUUID(), title: '历史'})).studySet.id;
    const b = await newDeck(secondSet), changed = await add(b); await add(b);
    let otherSession = await start(b); otherSession = (await rate(otherSession, 'good')).session; await rate(otherSession, 'easy');
    await cards.editCard(user, secondSet, b.id, changed.id, {version: 1, front: '修改后的问题', back: '修改后的回答'});
    await add(b);
    now = new Date(+now + 600000);
    const value = await center.summary(user);
    expect(value.totals).toMatchObject({studySetCount: 2, deckCount: 2, cardCount: 5, newCount: 2, dueCount: 1, scheduledCount: 2});
    expect(value.totals.nextDueAt).toBe('2026-11-26T12:00:00.000Z');
    const page = await center.decks(user, {filter: 'all'});
    expect(page.items.find(item => item.deckId === a.id)).toMatchObject({cardCount: 2, newCount: 0, dueCount: 1, scheduledCount: 1});
    expect((await spaced.queue(user, set, a.id)).candidates[0]!.cardId).toBe(first.id);
    expect(value.recent).toMatchObject({totalReviews: 4, activeDays: 1, ratings: {again: 1, hard: 0, good: 2, easy: 1}});
  });

  it('keeps account totals independent of the deck page size and validates owner/filter-bound cursors', async () => {
    for (let index = 0; index < 5; index++) await add(await newDeck(set, user, `卡组 ${index}`));
    await db.query("UPDATE study_flashcard_decks SET created_at='2026-11-25T00:00:00.123456Z' WHERE user_id=$1", [user]);
    const first = await center.decks(user, {filter: 'all', limit: '2'});
    expect(first.items).toHaveLength(2); expect(first.nextCursor).toBeTypeOf('string');
    expect((await center.summary(user)).totals).toMatchObject({deckCount: 5, cardCount: 5, newCount: 5});
    const ids = first.items.map(item => item.deckId); let cursor = first.nextCursor;
    while (cursor) {const page = await center.decks(user, {filter: 'all', limit: '2', cursor}); ids.push(...page.items.map(item => item.deckId)); cursor = page.nextCursor;}
    expect(new Set(ids).size).toBe(5); expect(ids).toHaveLength(5);
    await expect(center.decks(other, {filter: 'all', cursor: first.nextCursor!})).rejects.toMatchObject({code: 'invalid_input'});
    const forged = JSON.parse(Buffer.from(first.nextCursor!, 'base64url').toString('utf8')); forged.user = other;
    await expect(center.decks(other, {filter: 'all', cursor: Buffer.from(JSON.stringify(forged)).toString('base64url')})).rejects.toMatchObject({code: 'invalid_input'});
    await expect(center.decks(user, {filter: 'actionable', cursor: first.nextCursor!})).rejects.toMatchObject({code: 'invalid_input'});
    await expect(center.decks(user, {cursor: 'bad cursor'})).rejects.toMatchObject({code: 'invalid_input'});
    await expect(center.decks(user, {limit: '0'})).rejects.toThrow();
    await expect(center.decks(user, {now: '2099-01-01'})).rejects.toThrow();
  });

  it('does not disclose other accounts, trashed sets, deleted cards or deleted decks in counts and activity', async () => {
    const visible = await newDeck(); await add(visible); await rate(await start(visible));
    const hiddenSet = (await createStudySet(db, user, {clientRequestId: randomUUID(), title: '回收站'})).studySet.id;
    const hidden = await newDeck(hiddenSet); await add(hidden); await rate(await start(hidden));
    await db.query('INSERT INTO study_set_lifecycle(study_set_id,user_id,version,deleted_at) VALUES($1,$2,1,now())', [hiddenSet, user]);
    const otherSet = (await createStudySet(db, other, {clientRequestId: randomUUID(), title: '其他账户'})).studySet.id;
    await add(await newDeck(otherSet, other), other);
    const deletedCardDeck = await newDeck(), removed = await add(deletedCardDeck); await rate(await start(deletedCardDeck));
    await db.query('DELETE FROM study_flashcards WHERE id=$1', [removed.id]);
    const removedDeck = await newDeck(); await add(removedDeck); await rate(await start(removedDeck));
    await db.query('DELETE FROM study_flashcard_decks WHERE id=$1', [removedDeck.id]);
    expect((await center.summary(user)).totals).toMatchObject({studySetCount: 1, deckCount: 2, cardCount: 1, newCount: 0, scheduledCount: 1});
    expect((await center.summary(user)).recent.totalReviews).toBe(1);
    expect((await center.decks(user, {filter: 'all'})).items.map(item => item.deckId).sort()).toEqual([visible.id, deletedCardDeck.id].sort());
    await db.query('UPDATE study_set_lifecycle SET deleted_at=NULL WHERE study_set_id=$1', [hiddenSet]);
    expect((await center.summary(user)).totals.cardCount).toBe(2);
  });

  it('continues the original latest session without counting removed snapshot cards as live pending work', async () => {
    const deck = await newDeck(); const removed = await add(deck); await add(deck); await add(deck);
    const older = await start(deck); now = new Date(+now + 1); const latest = await start(deck);
    await db.query('DELETE FROM study_flashcards WHERE id=$1', [removed.id]);
    const value = await center.decks(user, {filter: 'resumable'});
    expect(value.items).toHaveLength(1);
    expect(value.items[0]!.resume).toEqual({sessionId: latest.id, nextIndex: 0, total: 3, remainingCount: 2});
    expect((await center.summary(user)).totals.resumableDeckCount).toBe(1);
    expect((await spaced.get(user, set, deck.id, latest.id)).current.staleReason).toBe('card_changed');
    expect(latest.id).not.toBe(older.id);
    await db.query('DELETE FROM study_flashcards WHERE deck_id=$1', [deck.id]);
    expect((await center.decks(user, {filter: 'resumable'})).items).toEqual([]);
    expect((await center.summary(user)).totals.resumableDeckCount).toBe(0);
  });

  it('counts only actual SRS ratings, including original versions, and excludes skip and free-flip records', async () => {
    const deck = await newDeck(), card = await add(deck);
    const free = (await cards.start(user, set, deck.id, {clientRequestId: randomUUID()})).session;
    await cards.review(user, set, deck.id, free.id, {clientRequestId: randomUUID(), version: 1, position: 0, cardId: card.id, rating: 'easy'});
    const first = await start(deck), concurrent = await start(deck); await rate(first, 'hard'); await rate(concurrent, 'easy');
    await cards.editCard(user, set, deck.id, card.id, {version: 1, front: '更新', back: '更新后的回答'});
    await rate(await start(deck), 'good');
    expect((await center.summary(user)).recent).toMatchObject({totalReviews: 2, ratings: {again: 0, hard: 1, good: 1, easy: 0}});
  });

  it('uses seven UTC calendar days and does not count future or older reviews', async () => {
    const deck = await newDeck(); await add(deck);
    now = new Date('2026-11-18T23:59:59.999Z'); await rate(await start(deck), 'again');
    now = new Date('2026-11-19T00:00:00.000Z'); await add(deck); await rate(await start(deck), 'good');
    now = new Date('2026-11-24T23:59:59.999Z'); await add(deck); await rate(await start(deck), 'easy');
    now = new Date('2026-11-25T12:00:00.000Z'); await add(deck); await rate(await start(deck), 'hard');
    now = new Date('2026-11-25T12:00:00.001Z'); await add(deck); await rate(await start(deck), 'again');
    now = new Date('2026-11-25T12:00:00.000Z');
    const recent = (await center.summary(user)).recent;
    expect(recent.totalReviews).toBe(3); expect(recent.activeDays).toBe(3);
    expect(recent.days.filter(day => day.count > 0)).toEqual([{date:'2026-11-19',count:1},{date:'2026-11-24',count:1},{date:'2026-11-25',count:1}]);
  });

  it('returns read-only statistics when SRS is disabled and rejects inactive identities', async () => {
    const deck = await newDeck(); await add(deck); await start(deck);
    const off = new ReviewCenterService(db, () => new Date(now), () => false);
    expect(await off.summary(user)).toMatchObject({enabled: false, totals: {newCount: 1, resumableDeckCount: 1}});
    expect(await off.decks(user)).toMatchObject({enabled: false});
    const cursor = (await center.decks(user, {limit: '1'})).nextCursor;
    expect(cursor).toBeNull();
    await db.query('UPDATE users SET deleted_at=now() WHERE id=$1', [user]);
    await expect(center.summary(user)).rejects.toMatchObject({code: 'unauthorized'});
    await expect(center.decks(user)).rejects.toMatchObject({code: 'unauthorized'});
  });

  it('rejects a cursor whose anchor has moved into the recycle bin instead of inventing an empty page', async () => {
    await add(await newDeck()); await add(await newDeck());
    const page = await center.decks(user, {filter: 'all', limit: '1'}); expect(page.nextCursor).not.toBeNull();
    await db.query('INSERT INTO study_set_lifecycle(study_set_id,user_id,version,deleted_at) VALUES($1,$2,1,now())', [set, user]);
    await expect(center.decks(user, {filter: 'all', cursor: page.nextCursor!})).rejects.toMatchObject({code: 'invalid_input'});
  });

  it('keeps the authenticated GET API strict and does not accept client time, duplicate or unknown parameters', async () => {
    await add(await newDeck());
    const origin = 'https://study.clyna.ai', csrf = 't'.repeat(43);
    const app = createApp(db, {releaseId:'review-center-test',rateLimitSecret:new Uint8Array(32).fill(9),sessionFetch:async (_url,init)=>Response.json({userId:new Headers(init?.headers).get('cookie')?.split('=')[1],csrfToken:csrf})});
    if (!app.routes.some(route => route.path === '/v1/study/review-center')) registerReviewCenterRoutes(app, db);
    const request = (path: string, expected = user) => app.request(path, {headers:{cookie:`__Host-planplan-session=${user}`,'X-PlanPlan-Expected-User':expected,origin}});
    expect((await request('/v1/study/review-center')).status).toBe(200);
    expect((await request('/v1/study/review-center/decks?filter=all&limit=1')).status).toBe(200);
    for (const query of ['filter=all&filter=resumable','filter=unknown','limit=0','now=2099','cursor=bad%20cursor']) expect((await request('/v1/study/review-center/decks?'+query)).status).toBe(400);
    expect((await request('/v1/study/review-center?now=2099')).status).toBe(400);
    expect((await request('/v1/study/review-center',other)).status).toBe(409);
    expect((await app.request('/v1/study/review-center')).status).toBe(401);
    const foreign = await app.request('/v1/study/review-center', {headers:{cookie:`__Host-planplan-session=${other}`,'X-PlanPlan-Expected-User':other,origin}});
    expect(foreign.status).toBe(200); expect((await foreign.json()).totals.cardCount).toBe(0);
    for (const path of ['/v1/study/review-center','/v1/study/review-center/decks']) {
      const denied = await app.request(path,{method:'POST',headers:{cookie:`__Host-planplan-session=${user}`,'X-PlanPlan-Expected-User':user,'X-CSRF-Token':csrf,'content-type':'application/json',origin},body:'{}'});
      expect(denied.status).toBe(405);
    }
    expect(await db.query('SELECT * FROM study_spaced_review_sessions')).toEqual([]);
  });
});
