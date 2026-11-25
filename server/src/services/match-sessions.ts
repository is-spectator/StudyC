import {createHash,randomInt,randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {Db,Queryable} from '../db/db.js';
import {GenerationError} from '../generation/types.js';
import {requireVisibleSet} from './set-visibility.js';
const uuid=z.uuid().transform(value=>value.toLowerCase()),version=z.number().int().min(1).max(2147483646);
const clean=(bytes:number)=>z.string().refine(value=>!!value.trim()&&!/[\u0000\uD800-\uDFFF]/u.test(value)&&Buffer.byteLength(value)<=bytes);
const pairsSchema=z.array(z.object({term:clean(2000),definition:clean(4000)}).strict()).min(2).max(40);
export const matchSessionStartInput=z.object({clientRequestId:uuid,expectedGameVersion:version}).strict();
export const matchSessionActionInput=z.object({clientRequestId:uuid,expectedVersion:version,cardId:uuid}).strict();
export const matchSessionListQuery=z.object({cursor:uuid.optional()}).strict();
export const MATCH_SESSION_TTL_MS=7*24*60*60*1000;
type Row=Record<string,any>;
type Card={id:string;pairIndex:number;side:'term'|'definition';text:string};
const missing=()=>new GenerationError('not_found','没有找到这局配对游戏。');
const conflict=()=>new GenerationError('version_conflict','这一局已在另一处更新，请读取最新状态后继续。');
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const iso=(value:Date|string)=>new Date(value).toISOString();
async function ownedGame(q:Queryable,user:string,set:string,game:string){await requireVisibleSet(q,user,set);const [row]=await q.query<Row>("SELECT * FROM study_experiences WHERE user_id=$1 AND study_set_id=$2 AND id=$3 AND kind='game' AND archived_at IS NULL FOR SHARE",[user,set,game]);if(!row)throw missing();return row;}
async function ownedSession(q:Queryable,user:string,set:string,game:string,id:string,lock=false){const [row]=await q.query<Row>(`SELECT * FROM study_match_sessions WHERE user_id=$1 AND study_set_id=$2 AND game_id=$3 AND id=$4${lock?' FOR UPDATE':''}`,[user,set,game,id]);if(!row)throw missing();return row;}
const receipt=(row:Row)=>({clientRequestId:row.client_request_id,appliedVersion:row.applied_version,outcome:row.outcome});

export class MatchSessionService {
  private now:()=>Date;
  constructor(private db:Db,options:{now?:()=>Date}={}){this.now=options.now??(()=>new Date());}
  private present(row:Row,detail=true){
    const now=this.now(),deadline=new Date(row.expires_at),ended=row.finished_at?new Date(row.finished_at):new Date(Math.min(now.getTime(),deadline.getTime()));
    const status=row.status==='completed'?'completed':now>=deadline?'expired':row.status;
    const elapsedMs=row.started_at?Math.max(0,ended.getTime()-new Date(row.started_at).getTime()):0;
    const matched:number[]=row.matched_pair_indexes,deck=row.deck as Card[];
    const summary={id:row.id,gameId:row.game_id,studySetId:row.study_set_id,gameVersion:row.game_version,title:row.title,status,version:row.version,pairCount:row.pair_count,matchedPairs:matched.length,
      attempts:row.attempts,clicks:row.clicks,accuracyPercent:row.attempts?Math.round(100*matched.length/row.attempts):0,elapsedMs,
      createdAt:iso(row.created_at),startedAt:row.started_at?iso(row.started_at):null,finishedAt:row.finished_at?iso(row.finished_at):null,expiresAt:iso(row.expires_at),serverNow:now.toISOString()};
    return detail?{...summary,cards:deck.map(({id,text})=>({id,text})),matchedCardIds:deck.filter(card=>matched.includes(card.pairIndex)).map(card=>card.id),selectedCardId:row.selected_card_id,lastOutcome:row.last_outcome}:summary;
  }
  async start(user:string,set:string,game:string,raw:unknown){
    const input=matchSessionStartInput.parse(raw),hash=digest([set,game,input.expectedGameVersion]);
    return this.db.tx(async q=>{
      const parent=await ownedGame(q,user,set,game);
      const [existing]=await q.query<Row>('SELECT * FROM study_match_sessions WHERE user_id=$1 AND client_request_id=$2',[user,input.clientRequestId]);
      if(existing){if(existing.creation_digest!==hash||existing.game_id!==game||existing.study_set_id!==set)throw new GenerationError('idempotency_conflict','同一次开局请求已用于其他游戏或版本。');return {session:this.present(existing),replayed:true};}
      if(parent.version!==input.expectedGameVersion)throw conflict();
      if(parent.data.mode!=='matching')throw new GenerationError('invalid_input','当前游戏类型不支持配对会话。');
      const pairs=pairsSchema.parse(parent.data.pairs),deck:Card[]=pairs.flatMap((pair,pairIndex)=>[{id:randomUUID(),pairIndex,side:'term' as const,text:pair.term},{id:randomUUID(),pairIndex,side:'definition' as const,text:pair.definition}]);
      for(let index=deck.length-1;index>0;index--){const other=randomInt(index+1);[deck[index],deck[other]]=[deck[other]!,deck[index]!];}
      const now=this.now(),expires=new Date(now.getTime()+MATCH_SESSION_TTL_MS);
      const [row]=await q.query<Row>('INSERT INTO study_match_sessions(user_id,study_set_id,game_id,game_version,title,pairs,deck,pair_count,client_request_id,creation_digest,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12) RETURNING *',[user,set,game,parent.version,parent.title,JSON.stringify(pairs),JSON.stringify(deck),pairs.length,input.clientRequestId,hash,now.toISOString(),expires.toISOString()]);
      return {session:this.present(row!),replayed:false};
    },`studyc:match:${user}`);
  }
  async get(user:string,set:string,game:string,id:string){return this.db.tx(async q=>{await ownedGame(q,user,set,game);return this.present(await ownedSession(q,user,set,game,id));});}
  async list(user:string,set:string,game:string,raw:unknown={}){
    const input=matchSessionListQuery.parse(raw);
    return this.db.tx(async q=>{
      await ownedGame(q,user,set,game);if(input.cursor)await ownedSession(q,user,set,game,input.cursor);
      const rows=await q.query<Row>(`SELECT * FROM study_match_sessions WHERE user_id=$1 AND study_set_id=$2 AND game_id=$3 ${input.cursor?'AND (created_at,id)<(SELECT created_at,id FROM study_match_sessions WHERE user_id=$1 AND id=$4)':''} ORDER BY created_at DESC,id DESC LIMIT 21`,[user,set,game,...(input.cursor?[input.cursor]:[])]);
      const [resume]=await q.query<{id:string}>("SELECT id FROM study_match_sessions WHERE user_id=$1 AND study_set_id=$2 AND game_id=$3 AND status<>'completed' AND expires_at>$4 ORDER BY created_at DESC,id DESC LIMIT 1",[user,set,game,this.now().toISOString()]);
      return {items:rows.slice(0,20).map(row=>this.present(row,false)),nextCursor:rows.length>20?rows[19]!.id:null,resumeSessionId:resume?.id??null};
    });
  }
  async action(user:string,set:string,game:string,id:string,raw:unknown){
    const input=matchSessionActionInput.parse(raw),hash=digest([id,input.expectedVersion,input.cardId]);
    return this.db.tx(async q=>{
      await ownedGame(q,user,set,game);const row=await ownedSession(q,user,set,game,id,true);
      const [existing]=await q.query<Row>('SELECT * FROM study_match_actions WHERE user_id=$1 AND client_request_id=$2',[user,input.clientRequestId]);
      if(existing){if(existing.session_id!==id||existing.request_digest!==hash)throw new GenerationError('idempotency_conflict','同一次点击请求的内容已经变化。');return {session:this.present(row),replayed:true,receipt:receipt(existing)};}
      if(row.version!==input.expectedVersion)throw conflict();
      const now=this.now();if(row.status==='completed'||now.getTime()>=new Date(row.expires_at).getTime())throw new GenerationError('job_conflict',row.status==='completed'?'这局已经完成，请开始新一局。':'这局已经过期，可查看战绩并开始新一局。');
      if(row.version>=2147483646||row.clicks>=1000000)throw new GenerationError('job_conflict','这局操作数量已达上限，请开始新一局。');
      const deck=row.deck as Card[],card=deck.find(card=>card.id===input.cardId),matched:number[]=[...row.matched_pair_indexes];
      if(!card||matched.includes(card.pairIndex)||row.selected_card_id===card.id)throw new GenerationError('invalid_input','这张卡片不可再次选择，请读取当前局面。');
      let selected:string|null=card.id,attempts:number=row.attempts,outcome:{type:string;cardIds:string[]}={type:'selected',cardIds:[card.id]};
      if(row.selected_card_id){const first=deck.find(card=>card.id===row.selected_card_id);if(!first||matched.includes(first.pairIndex))throw new GenerationError('job_conflict','当前局面需要重新读取。');attempts++;selected=null;if(first.pairIndex===card.pairIndex&&first.side!==card.side){matched.push(card.pairIndex);outcome={type:matched.length===row.pair_count?'completed':'correct',cardIds:[first.id,card.id]};}else outcome={type:'incorrect',cardIds:[first.id,card.id]};}
      const completed=matched.length===row.pair_count,started=row.started_at?iso(row.started_at):now.toISOString();
      const [updated]=await q.query<Row>(`UPDATE study_match_sessions SET version=version+1,status=$2,selected_card_id=$3,matched_pair_indexes=$4,attempts=$5,clicks=clicks+1,last_outcome=$6::jsonb,started_at=$7,finished_at=$8 WHERE id=$1 AND version=$9 RETURNING *`,[id,completed?'completed':'playing',selected,matched,attempts,JSON.stringify(outcome),started,completed?new Date(Math.max(now.getTime(),new Date(started).getTime())).toISOString():null,input.expectedVersion]);
      if(!updated)throw conflict();
      const [written]=await q.query<Row>('INSERT INTO study_match_actions(user_id,study_set_id,game_id,session_id,client_request_id,expected_version,card_id,applied_version,request_digest,outcome,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11) RETURNING *',[user,set,game,id,input.clientRequestId,input.expectedVersion,input.cardId,updated.version,hash,JSON.stringify(outcome),now.toISOString()]);
      return {session:this.present(updated),replayed:false,receipt:receipt(written!)};
    },`studyc:match:${user}`);
  }
  async actionReceipt(user:string,set:string,game:string,id:string,requestId:string){
    return this.db.tx(async q=>{await ownedGame(q,user,set,game);const session=await ownedSession(q,user,set,game,id);const [action]=await q.query<Row>('SELECT * FROM study_match_actions WHERE user_id=$1 AND session_id=$2 AND client_request_id=$3',[user,id,requestId]);return {session:this.present(session),receipt:action?receipt(action):null};},`studyc:match:${user}`);
  }
}
