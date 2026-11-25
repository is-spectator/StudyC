import type { Hono } from 'hono';
import type { Db } from '../db/db.js';
import type { StudyEnv } from './auth.js';
import { StudyInputError } from '../services/study-data.js';
import { ReviewCenterService } from '../services/review-center.js';

export function registerReviewCenterRoutes(app: Hono<StudyEnv>, db: Db) {
  const service = new ReviewCenterService(db);
  app.get('/v1/study/review-center', async c => {
    if (Object.keys(c.req.query()).length) throw new StudyInputError('复习总览不接受查询参数。');
    return c.json(await service.summary(c.get('userId')));
  });
  app.get('/v1/study/review-center/decks', async c => {
    if (Object.values(c.req.queries()).some(values => values.length !== 1)) throw new StudyInputError('查询参数不能重复。');
    return c.json(await service.decks(c.get('userId'), c.req.query()));
  });
}
