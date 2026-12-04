import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { Db } from "../db/db.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import type { StudyEnv } from "./auth.js";
import { GenerationError } from "../generation/types.js";
import { KnowledgePracticeService } from "../services/knowledge-practices.js";
import { readJson } from "./study.js";

export function registerKnowledgePracticeRoutes(app:Hono<StudyEnv>,db:Db,limits:SharedRateLimiter){
  const service=new KnowledgePracticeService(db),root="/v1/study/knowledge-practices";
  const guard:MiddlewareHandler<StudyEnv>=async(c,next)=>{
    const expected=c.req.path===root?"GET":"POST";
    if(c.req.method!==expected){c.header("Allow",expected);return c.json({error:{code:"method_not_allowed",message:"请求方法不支持。"}},405);}
    if(Object.keys(c.req.query()).length)throw new GenerationError("invalid_input","这个请求不接受查询参数。");
    await next();
  };
  app.use(root,guard);app.use(root+"/*",guard);
  app.get(root,async c=>c.json(await service.list(c.get("userId"))));
  app.post(root+"/start",async c=>{
    await limits.consume("write",c.get("userId"),120);
    const result=await service.start(c.get("userId"),await readJson(c,2048));
    return c.json(result,result.replayed?200:201);
  });
  app.post(root+"/:id/start",async c=>{
    await limits.consume("write",c.get("userId"),120);
    const result=await service.start(c.get("userId"),await readJson(c,2048),z.uuid().parse(c.req.param("id")));
    return c.json(result,result.replayed?200:201);
  });
}
