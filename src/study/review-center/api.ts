import { AuthApiError, throwIfAborted, type RequestOptions } from '../../auth/api.ts';

export type ReviewFilter = 'actionable' | 'all' | 'resumable';
export type ReviewCounts = {cardCount:number;newCount:number;dueCount:number;scheduledCount:number;nextDueAt:string|null};
export type ReviewSummary = {enabled:boolean;serverNow:string;scope:'visible_account';totals:ReviewCounts&{studySetCount:number;deckCount:number;resumableDeckCount:number};
  recent:{windowStart:string;windowEnd:string;totalReviews:number;ratings:{again:number;hard:number;good:number;easy:number};activeDays:number;days:{date:string;count:number}[]}};
export type ReviewDeck = ReviewCounts & {studySetId:string;studySetTitle:string;deckId:string;title:string;lastReviewedAt:string|null;
  resume:{sessionId:string;nextIndex:number;total:number;remainingCount:number}|null};
export type ReviewDeckPage = {enabled:boolean;serverNow:string;items:ReviewDeck[];nextCursor:string|null};
type Request = <T>(path:string, options?:RequestOptions)=>Promise<T>;
const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const count=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>=0;
const date=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const text=(value:unknown,max:number):value is string=>typeof value==='string'&&!!value.trim()&&value.length<=max&&!/[\u0000\uD800-\uDFFF]/u.test(value);
function invalid():never{throw new AuthApiError('invalid_response','复习中心返回的数据不完整，请重新读取。',502);}
function counts(value:Record<string,unknown>,now:string){
  if(!count(value.cardCount)||!count(value.newCount)||!count(value.dueCount)||!count(value.scheduledCount)
    ||value.cardCount!==value.newCount+value.dueCount+value.scheduledCount
    ||(value.scheduledCount===0?value.nextDueAt!==null:!date(value.nextDueAt)||Date.parse(value.nextDueAt)<=Date.parse(now)))invalid();
}
export function parseReviewSummary(raw:unknown):ReviewSummary{
  if(!object(raw)||typeof raw.enabled!=='boolean'||!date(raw.serverNow)||raw.scope!=='visible_account'||!object(raw.totals)||!object(raw.recent))invalid();
  const totals=raw.totals,recent=raw.recent;counts(totals,raw.serverNow);
  if(!count(totals.studySetCount)||!count(totals.deckCount)||!count(totals.resumableDeckCount)
    ||totals.studySetCount>totals.deckCount||totals.resumableDeckCount>totals.deckCount
    ||totals.deckCount===0&&totals.cardCount!==0||!count(recent.totalReviews)||!count(recent.activeDays)||recent.activeDays>7
    ||!object(recent.ratings)||!Array.isArray(recent.days)||recent.days.length!==7||recent.windowEnd!==raw.serverNow)invalid();
  const now=new Date(raw.serverNow),start=Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()-6);
  if(recent.windowStart!==new Date(start).toISOString())invalid();
  let total=0,active=0;
  for(const [index,day] of recent.days.entries()){
    if(!object(day)||day.date!==new Date(start+index*86400000).toISOString().slice(0,10)||!count(day.count))invalid();
    total+=day.count;if(day.count>0)active++;
  }
  let ratingTotal=0;for(const key of ['again','hard','good','easy']){if(!count(recent.ratings[key]))invalid();ratingTotal+=recent.ratings[key];}
  if(total!==recent.totalReviews||ratingTotal!==total||active!==recent.activeDays)invalid();
  return raw as ReviewSummary;
}
export function parseReviewDeckPage(raw:unknown,filter:ReviewFilter):ReviewDeckPage{
  if(!object(raw)||typeof raw.enabled!=='boolean'||!date(raw.serverNow)||!Array.isArray(raw.items)||raw.items.length>50
    ||raw.nextCursor!==null&&(typeof raw.nextCursor!=='string'||!/^[A-Za-z0-9_-]{1,1024}$/.test(raw.nextCursor)))invalid();
  const seen=new Set<string>();
  for(const value of raw.items){
    if(!object(value)||!uuid(value.studySetId)||!uuid(value.deckId)||seen.has(value.deckId)||!text(value.studySetTitle,120)||!text(value.title,320))invalid();
    seen.add(value.deckId);counts(value,raw.serverNow);
    if(value.lastReviewedAt!==null&&(!date(value.lastReviewedAt)||Date.parse(value.lastReviewedAt)>Date.parse(raw.serverNow)))invalid();
    if(value.resume!==null){const session=value.resume;
      if(!object(session)||!uuid(session.sessionId)||!count(session.nextIndex)||!count(session.total)||session.total<1||session.total>20
        ||session.nextIndex>=session.total||!count(session.remainingCount)||session.remainingCount<1
        ||session.remainingCount>session.total-session.nextIndex||session.remainingCount>Number(value.cardCount))invalid();
    }
    if(filter==='actionable'&&Number(value.newCount)+Number(value.dueCount)===0||filter==='resumable'&&value.resume===null)invalid();
  }
  return raw as ReviewDeckPage;
}
export function reviewDeckPath(deck:Pick<ReviewDeck,'studySetId'|'deckId'|'resume'>,resume=false):string{
  if(!uuid(deck.studySetId)||!uuid(deck.deckId)||resume&&(!deck.resume||!uuid(deck.resume.sessionId)))throw new TypeError('Invalid review target');
  return `/platform/studyset/${deck.studySetId.toLowerCase()}/flashcards?flashcardDeck=${deck.deckId.toLowerCase()}`
    +(resume?'&spacedReviewSession='+deck.resume!.sessionId.toLowerCase():'');
}
export function createReviewCenterApi(request:Request){
  async function call(path:string,signal?:AbortSignal){throwIfAborted(signal);const value=await request<unknown>(path,{signal});throwIfAborted(signal);return value;}
  return {
    async summary(signal?:AbortSignal){return parseReviewSummary(await call('/v1/study/review-center',signal));},
    async decks(input:{filter:ReviewFilter;limit?:number;cursor?:string},signal?:AbortSignal){
      if(!['actionable','all','resumable'].includes(input.filter)||input.limit!==undefined&&(!Number.isInteger(input.limit)||input.limit<1||input.limit>50)
        ||input.cursor!==undefined&&!/^[A-Za-z0-9_-]{1,1024}$/.test(input.cursor))throw new TypeError('Invalid review filter');
      const params=new URLSearchParams({filter:input.filter,limit:String(input.limit??12),...(input.cursor?{cursor:input.cursor}:{})});
      return parseReviewDeckPage(await call('/v1/study/review-center/decks?'+params,signal),input.filter);
    },
  };
}
