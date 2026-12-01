import { createHash } from "node:crypto";
import { RuntimeError } from "./manager.mjs";
export function validateProjection(p, epoch) {
  const f = p?.fields;
  if (
    !p ||
    Object.keys(p).sort().join(",") !==
      "epoch,fields,profileVersion,schemaVersion" ||
    p.schemaVersion !== 1 ||
    p.epoch !== epoch ||
    !Number.isSafeInteger(p.profileVersion) ||
    p.profileVersion < 1 ||
    !f ||
    Object.keys(f).sort().join(",") !==
      "dailyMinutes,explanationStyle,goal,language" ||
    typeof f.goal !== "string" ||
    f.goal.length > 1000 ||
    /[\u0000\uD800-\uDFFF]/u.test(f.goal) ||
    ![null, 15, 30, 45, 60].includes(f.dailyMinutes) ||
    ![null, "zh-CN", "en"].includes(f.language) ||
    ![null, "examples_first", "steps_first", "concise"].includes(
      f.explanationStyle,
    )
  )
    throw new RuntimeError("invalid_projection");
  const payload = {
    schemaVersion: 1,
    epoch,
    profileVersion: p.profileVersion,
    fields: {
      goal: f.goal,
      dailyMinutes: f.dailyMinutes,
      language: f.language,
      explanationStyle: f.explanationStyle,
    },
  };
  const sha256 = createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex");
  return { payload, sha256 };
}
// Fixed location, no filesystem path accepted from the caller. The mirror is
// outside autonomous MemFS; only the frozen study_profile tool supplies the
// current turn's authoritative version to avoid newer preferences leaking into
// an older queued/retried request.
export const projectionWriter = `import fs from 'node:fs/promises';import assert from 'node:assert/strict';const x=JSON.parse(Buffer.from(process.argv[1],'base64url').toString()),path='/state/.studyc-profile.json';let old;try{const st=await fs.lstat(path);assert(st.isFile()&&!st.isSymbolicLink());old=JSON.parse(await fs.readFile(path,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}if(old){assert.equal(old.payload.epoch,x.payload.epoch);assert(old.payload.profileVersion<=x.payload.profileVersion,'stale projection');if(old.payload.profileVersion===x.payload.profileVersion)assert.equal(old.sha256,x.sha256)}const tmp=path+'.tmp';await fs.rm(tmp,{force:true});const f=await fs.open(tmp,'wx',384);try{await f.writeFile(JSON.stringify(x));await f.sync()}finally{await f.close()}await fs.rename(tmp,path);const d=await fs.open('/state','r');try{await d.sync()}finally{await d.close()}console.log(JSON.stringify({profileVersion:x.payload.profileVersion,sha256:x.sha256}));`;
