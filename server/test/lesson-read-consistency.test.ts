import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db, Transaction } from '../src/db/db.js';
import { CourseService } from '../src/services/courses.js';
import { LearnerService, EMPTY_LEARNER_FIELDS } from '../src/services/learner.js';
import { LessonPreparationService } from '../src/services/lesson-preparations.js';
import { LessonSessionService } from '../src/services/lesson-sessions.js';
import { createStudySet } from '../src/services/study-data.js';
import { EMPTY_LESSON_DRAFT, type LessonSessionView } from '../src/teaching/lesson-session-contracts.js';
import { openTestDb } from './database.js';

/** PGlite serializes whole transactions, hiding READ COMMITTED statement races.
 * Execute the reader's real SQL statement by statement, while the writer still
 * commits atomically. Honor exactly the service-provided advisory lock keys. */
function interleave(db: Db, ignoreReaderLock = false) {
  let selected!: () => void, release!: () => void;
  const rowSelected = new Promise<void>(resolve => { selected = resolve; });
  const continueRead = new Promise<void>(resolve => { release = resolve; });
  const tails = new Map<string, Promise<void>>();
  async function serialize<T>(run: () => Promise<T>, key?: string): Promise<T> {
    if (!key) return run();
    const previous = tails.get(key) ?? Promise.resolve();
    let unlock!: () => void;
    const turn = new Promise<void>(resolve => { unlock = resolve; });
    tails.set(key, previous.then(() => turn));
    await previous;
    try { return await run(); } finally { unlock(); }
  }
  let paused = false, writerEntered = false;
  const base = { query: db.query.bind(db), exec: db.exec.bind(db), close: async () => {} };
  const reader: Db = {
    ...base,
    tx: <T>(run: (q: Transaction) => Promise<T>, key?: string) => serialize(() => run({
      exec: base.exec,
      query: async <R>(sql: string, params?: unknown[]) => {
        const rows = await db.query<R>(sql, params);
        if (!paused && sql.includes('FROM study_lesson_sessions s JOIN study_courses')) {
          paused = true; selected(); await continueRead;
        }
        return rows;
      },
    }), ignoreReaderLock ? undefined : key),
  };
  const writer: Db = {
    ...base,
    tx: <T>(run: (q: Transaction) => Promise<T>, key?: string) => serialize(async () => {
      writerEntered = true;
      return db.tx(run, key);
    }, key),
  };
  return { reader, writer, rowSelected, release, writerEntered: () => writerEntered };
}

describe('lesson projections under concurrent answer commits', () => {
  let db: Db, user: string, set: string, courseId: string;
  beforeEach(async () => {
    db = await openTestDb();
    user = (await db.query<{ id: string }>('INSERT INTO users(id) VALUES(DEFAULT) RETURNING id'))[0]!.id;
    set = (await createStudySet(db, user, { clientRequestId: randomUUID(), title: '并发课堂' })).studySet.id;
    await new LearnerService(db).edit(user, { expectedVersion: 0, fields: EMPTY_LEARNER_FIELDS });
    const courses = new CourseService(db);
    courseId = (await courses.create(user, set, { clientRequestId: randomUUID(), templateId: 'segment-counting-v1', expectedLearnerVersion: 1 })).course.id;
    await courses.confirm(user, set, courseId, { clientRequestId: randomUUID(), expectedVersion: 1 });
  }, 30000);
  afterEach(async () => db.close());

  async function submit(db: Db, session: LessonSessionView) {
    return new LessonSessionService(db).act(user, set, session.id, {
      clientRequestId: randomUUID(), expectedVersion: session.version,
      stepId: session.currentStep!.id, action: 'submit',
      answer: { ...structuredClone(EMPTY_LESSON_DRAFT), adultHelp: 'none', total: 3 },
    });
  }
  async function race<T>(read: (db: Db) => Promise<T>, session: LessonSessionView, ignoreReaderLock = false) {
    const h = interleave(db, ignoreReaderLock);
    const pendingRead = read(h.reader);
    await h.rowSelected;
    const pendingWrite = submit(h.writer, session);
    let enteredBeforeRelease = false;
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      enteredBeforeRelease = h.writerEntered();
      // Force the missing-lock case to commit before the projection's later SELECTs.
      if (enteredBeforeRelease) await pendingWrite;
    } finally { h.release(); }
    return { snapshot: await pendingRead, committed: await pendingWrite, enteredBeforeRelease };
  }

  it.each(['get', 'operation', 'record', 'course_step', 'diagnostic_replay'] as const)(
    '%s serializes with answer writes and never mixes lesson revisions', async method => {
      let session: LessonSessionView, read: (db: Db) => Promise<unknown>;
      if (method === 'diagnostic_replay') {
        const preparations = new LessonPreparationService(db);
        const { preparation } = await preparations.create(user, set, {
          clientRequestId: randomUUID(), expectedLearnerVersion: 1,
          settings: { adultAvailability: 'present', sessionMinutes: 10, diagnosticMode: 'take', presentationPreference: 'unspecified', expressionPreference: 'unspecified' },
        });
        const input = { clientRequestId: randomUUID(), expectedVersion: preparation.version };
        session = (await preparations.startDiagnostic(user, set, preparation.id, input)).session;
        read = database => new LessonPreparationService(database).startDiagnostic(user, set, preparation.id, input);
      } else {
        session = (await new LessonSessionService(db).start(user, set, courseId, { clientRequestId: randomUUID(), expectedCourseVersion: 1 })).session;
        const key = session.lastOperation!.clientRequestId;
        read = database => {
          const lessons = new LessonSessionService(database);
          if (method === 'get') return lessons.get(user, set, session.id);
          if (method === 'operation') return lessons.operation(user, set, session.id, key);
          if (method === 'record') return lessons.record(user, set, session.id);
          return new CourseService(database).step(user, set, courseId, 1, session.currentStep!.id);
        };
      }
      const before = await read(db);
      const result = await race(read, session);
      expect(result.enteredBeforeRelease).toBe(false);
      expect(result.snapshot).toEqual(before);
      expect(result.committed.session.version).toBe(session.version + 1);
      const after = await new LessonSessionService(db).get(user, set, session.id);
      expect(after.version).toBe(result.committed.session.version);
      expect(after.lastOperation!.sessionVersion).toBe(after.version);
      expect(after.attempts).toHaveLength(1);
    },
  );

  it('the controlled interleave reproduces the stale session/new receipt race without the reader lock', async () => {
    const service = new LessonSessionService(db);
    const session = (await service.start(user, set, courseId, { clientRequestId: randomUUID(), expectedCourseVersion: 1 })).session;
    const result = await race(database => new LessonSessionService(database).get(user, set, session.id), session, true);
    expect(result.enteredBeforeRelease).toBe(true);
    expect(result.snapshot.version).toBe(session.version);
    expect(result.snapshot.lastOperation!.sessionVersion).toBe(session.version + 1);
    expect(result.snapshot.attempts).toHaveLength(1);
  });
});
