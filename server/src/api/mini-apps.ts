import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import type { GenerationStore } from '../generation/store.js';
import { GenerationError } from '../generation/types.js';
import type { SharedRateLimiter } from '../runtime/rate-limit.js';
import { MiniAppService } from '../services/mini-apps.js';
import type { StudyEnv } from './auth.js';
import { readJson } from './study.js';

const uuid = z.uuid().transform(value => value.toLowerCase());
const version = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.number().int().max(2147483646));
function query(c: Context<StudyEnv>) {
  if (Object.values(c.req.queries()).some(value => value.length !== 1)) throw new GenerationError('invalid_input', '查询参数不能重复。');
  return c.req.query();
}
function noQuery(c: Context<StudyEnv>) {
  if (Object.keys(c.req.query()).length) throw new GenerationError('invalid_input', '这个请求不接受查询参数。');
}
export function registerMiniAppRoutes(app: Hono<StudyEnv>, db: Db, generations: GenerationStore | undefined, limits: SharedRateLimiter) {
  const service = generations ? new MiniAppService(db, generations) : undefined;
  const available = () => { if (!service) throw new GenerationError('service_unavailable', '应用生成服务暂时不可用。'); return service; };
  const ids = (c: Context<StudyEnv>) => [c.get('userId'), uuid.parse(c.req.param('setId')), uuid.parse(c.req.param('appId'))] as const;
  const job = (c: Context<StudyEnv>) => uuid.parse(c.req.param('jobId'));
  const body = async (c: Context<StudyEnv>) => { noQuery(c); await limits.consume('write', c.get('userId'), 120); return readJson(c, 16 * 1024); };
  const root = '/v1/study/sets/:setId/apps/:appId';
  app.get(root + '/builds', async c => c.json(await available().listBuilds(...ids(c), query(c))));
  app.post(root + '/builds', async c => { const result = await available().createBuild(...ids(c), await body(c)); return c.json({build: result.build}, result.replayed ? 200 : 202); });
  app.get(root + '/builds/:jobId', async c => { noQuery(c); return c.json({build: await available().getBuild(...ids(c), job(c))}); });
  app.get(root + '/versions', async c => c.json(await available().listVersions(...ids(c), query(c))));
  app.post(root + '/versions', async c => { const result = await available().saveVersion(...ids(c), await body(c)); return c.json(result, result.replayed ? 200 : 201); });
  app.get(root + '/versions/:version', async c => { noQuery(c); return c.json({version: await available().getVersion(...ids(c), version.parse(c.req.param('version')))}); });
}
