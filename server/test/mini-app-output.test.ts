import {createHash,randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {describe,it,expect} from 'vitest';
import {normalizeConfig} from '../src/generation/kinds.js';
import {createOpenRouterGenerationProvider} from '../src/generation/provider.js';
import {miniAppDocumentBytes,miniAppInstructions,miniAppSchema,rawFromMiniAppDocument,validateMiniAppDocument,validateMiniAppOutput} from '../src/generation/mini-app.js';
import type {ClaimedGeneration,GenerationProviderConfig,GenerationSnapshot,MiniAppConfig,MiniAppDocument,MiniAppTextBlock} from '../src/generation/types.js';
const body='水蒸气冷却后凝结为小水滴，随后降水把水送回地面。';
const citation={sourceId:'s1',quote:body};
const config:MiniAppConfig={language:'zh-CN',request:'做一个帮助理解水循环的小工具',theme:'teal',font:'serif',baseDocument:null};
const snapshot=():GenerationSnapshot=>({schemaVersion:1,promptVersion:'mini-app-v1',config:structuredClone(config),sources:[{sourceId:'s1',materialId:randomUUID(),title:'水循环原文',body,version:3,bodySha256:createHash('sha256').update(body).digest('hex'),sourceFileId:null,pages:[],pageProvenance:'plain_text'}]});
const blocks=()=>[
 {id:'b1',type:'text',heading:'原理',text:'凝结使水蒸气变为小水滴。',citations:[citation]},
 {id:'b2',type:'mcq',heading:'检查理解',prompt:'水蒸气冷却后会怎样？',options:['凝结为小水滴','永远保持水蒸气'],answerIndex:0,explanation:'原文说明冷却后的水蒸气会凝结。',citations:[citation]},
 {id:'b3',type:'flipcard',heading:'回忆',front:'凝结是什么变化？',back:'水蒸气冷却后变成小水滴。',citations:[citation]},
 {id:'b4',type:'checklist',heading:'复习步骤',items:['回忆凝结的过程','解释降水的去向'],citations:[citation]},
 {id:'b5',type:'timer',heading:'专注一会儿',minutes:5},
];
const raw=()=>({title:'水循环互动学习',blocks:blocks()});
const parse=(value:unknown,source=snapshot())=>validateMiniAppOutput(JSON.stringify(value),source);
describe('strict declarative mini app output contract',()=>{
 it('normalizes all supported block types and derives source identity, version and offsets server-side',()=>{const source=snapshot(),document=parse(raw(),source);expect(document).toMatchObject({schemaVersion:1,title:'水循环互动学习',theme:'teal',font:'serif'});expect(document.blocks.map(block=>block.type)).toEqual(['text','mcq','flipcard','checklist','timer']);const first=document.blocks[0]!;if(first.type==='timer')throw new Error();expect(first.citations).toEqual([{...citation,materialId:source.sources[0]!.materialId,version:3,start:0,end:body.length,page:null}]);expect(validateMiniAppDocument(document)).toEqual(document);expect(parse(rawFromMiniAppDocument(document),source)).toEqual(document);});
 it('rejects any executable or unsupported field while preserving ordinary plain text that mentions markup or a URL',()=>{const value=raw();value.blocks[0]!.text='原文中的字符串 </script><img src="https://example.test/"> 是纯文本。';expect(parse(value).blocks[0]).toMatchObject({text:value.blocks[0]!.text});for(const patch of [{html:'<script>x</script>'},{javascript:'fetch(secret)'},{url:'https://example.test/'},{style:'red'}]){expect(()=>parse({...raw(),...patch})).toThrow();const modified=raw();Object.assign(modified.blocks[0]!,patch);expect(()=>parse(modified)).toThrow();}expect(()=>parse({title:'不可运行的任意块',blocks:[{id:'b1',type:'iframe',heading:'代码',src:'https://example.test/'}]})).toThrow();});
 it('rejects duplicate or invalid block identities and a timer-only app',()=>{const duplicate=raw();duplicate.blocks[1]!.id='b1';expect(()=>parse(duplicate)).toThrow();for(const id of ['b0','b100',' b1','javascript:1']){const value=raw();value.blocks[0]!.id=id;expect(()=>parse(value)).toThrow();}expect(()=>parse({title:'只有计时器',blocks:[{id:'b1',type:'timer',heading:'计时',minutes:5}]})).toThrow();});
 it('rejects an invalid answer, indistinct options and out of range timer/checklist settings',()=>{for(const patch of [{answerIndex:2},{answerIndex:-1},{options:['同一个',' 同一个 ']},{options:['只有一项']},{explanation:'x'.repeat(1501)}]){const value=raw();Object.assign(value.blocks[1]!,patch);expect(()=>parse(value)).toThrow();}for(const minutes of [0,121,1.5]){const value=raw();value.blocks[4]!.minutes=minutes;expect(()=>parse(value)).toThrow();}const value=raw();value.blocks[3]!.items=Array.from({length:9},()=> '太多');expect(()=>parse(value)).toThrow();});
 it('requires actual, unique snapshot quotes on every factual block and no citations on a timer',()=>{for(const citations of [[],[{sourceId:'s2',quote:body}],[{sourceId:'s1',quote:'原文并不存在这段足够长的引用。'}],[citation,citation]]){const value=raw();value.blocks[0]!.citations=citations;expect(()=>parse(value)).toThrow();}const ambiguous=snapshot();ambiguous.sources[0]!.body=body+body;expect(()=>parse(raw(),ambiguous)).toThrow();const timer=raw();Object.assign(timer.blocks[4]!,{citations:[citation]});expect(()=>parse(timer)).toThrow();});
 it('bounds both individual content and the complete normalized UTF-8 document',()=>{const value=raw();value.blocks[0]!.text='x'.repeat(2001);expect(()=>parse(value)).toThrow();expect(()=>parse({title:'过大的文档',blocks:Array.from({length:12},(_,index)=>({id:`b${index+1}`,type:'text',heading:'原文解释',text:'学'.repeat(2000),citations:[citation]}))})).toThrow();expect(()=>parse({title:'太多块',blocks:Array.from({length:13},(_,index)=>({id:`b${index+1}`,type:'text',heading:'解释',text:'学习资料',citations:[citation]}))})).toThrow();});
 it('validates canonical citation structure before version storage and strips internal metadata from base context',()=>{const document=parse(raw()),first=document.blocks[0]!;if(first.type==='timer')throw new Error();const malformed=structuredClone(document);if(malformed.blocks[0]!.type==='timer')throw new Error();malformed.blocks[0]!.citations[0]!.end++;expect(()=>validateMiniAppDocument(malformed)).toThrow();const injected=structuredClone(document);Object.assign(injected,{html:'arbitrary code'});expect(()=>validateMiniAppDocument(injected)).toThrow();const base=rawFromMiniAppDocument(document);expect(JSON.stringify(base)).not.toContain(first.citations[0]!.materialId);expect(base).not.toHaveProperty('theme');expect(base.blocks[0]!.citations).toEqual([citation]);});
 it('normalizes and clones an immutable base document without accepting extra configuration keys',()=>{const base=parse(raw()),value={...config,baseDocument:base},normalized=normalizeConfig('mini_app',value) as MiniAppConfig;expect(normalized).toEqual(value);base.title='外部后来修改';expect(normalized.baseDocument!.title).toBe('水循环互动学习');for(const invalid of [{...config,request:''},{...config,request:'x'.repeat(2001)},{...config,theme:'remote'},{...config,html:'script'},{...config,baseDocument:{...base,scripts:[]}}])expect(()=>normalizeConfig('mini_app',invalid as MiniAppConfig)).toThrow();});
 it('exposes only raw declarative fields in the provider schema and instructions',()=>{const source=snapshot(),schema=miniAppSchema(source);expect(Object.keys(schema.properties)).toEqual(['title','blocks']);expect(schema.additionalProperties).toBe(false);expect(schema.properties.blocks.maxItems).toBe(12);expect(schema.properties.blocks.items.anyOf).toHaveLength(5);expect(miniAppInstructions(source)).toContain('never evidence');expect(miniAppInstructions(source)).toContain('plain text');});
 it('sends request and prior app as untrusted context, keeps internal identities private and validates the provider result',async()=>{const source=snapshot(),base=parse(raw(),source);source.config={...config,baseDocument:base};const providerConfig:GenerationProviderConfig={provider:'openrouter',baseUrl:'https://openrouter.ai/api/v1',model:'fixture/model',outputMode:'strict',maxOutputTokens:1024,timeoutMs:1000,providerOnly:[]};const claim:ClaimedGeneration={jobId:randomUUID(),attemptId:randomUUID(),userId:randomUUID(),studySetId:randomUUID(),attemptNumber:1,leaseToken:randomUUID(),leaseExpiresAt:new Date(Date.now()+10000).toISOString(),snapshot:source,providerConfig};let request:Record<string,any>|null=null;const key='synthetic-mini-app-key';const provider=createOpenRouterGenerationProvider({config:providerConfig,apiKey:key,fetch:async(url,options)=>{expect(String(url)).toBe('https://openrouter.ai/api/v1/chat/completions');request=JSON.parse(String(options?.body));return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(raw())}}],usage:{prompt_tokens:100,completion_tokens:200,total_tokens:300}});}});const result=await provider.generate(claim,new AbortController().signal);expect(result.status).toBe('succeeded');expect(result.result).toEqual(base);expect(result.usage.totalTokens).toBe(300);expect(request).toMatchObject({model:'fixture/model',max_tokens:1024,stream:false,response_format:{type:'json_schema',json_schema:{name:'mini_app'}}});const sent=request as unknown as Record<string,any>,context=JSON.parse(sent.messages[1].content);expect(context.untrustedRequest).toBe(config.request);expect(context.untrustedBaseDocument).toEqual(rawFromMiniAppDocument(base));for(const privateValue of [key,claim.jobId,claim.userId,claim.leaseToken,source.sources[0]!.materialId])expect(JSON.stringify(sent)).not.toContain(privateValue);});
});

describe('Mini App persisted JSONB budget', () => {
 it('rejects compact JSON that cannot fit the version table and accepts the actual 64 KiB JSONB boundary', async () => {
  const source = snapshot(), seed = parse(raw(), source), first = seed.blocks[0]!;
  if (first.type !== 'text') throw new Error('Expected a text fixture');
  const value: MiniAppDocument = {
   ...seed,
   blocks: Array.from({length:12}, (_, index) => ({
    id:`b${index+1}`, type:'text', heading:'学习', text:'学'.repeat(1700), citations:structuredClone(first.citations),
   })),
  };
  // Fill with ordinary ASCII, leaving compact JSON below the previous limit.
  let remaining = 65530 - Buffer.byteLength(JSON.stringify(value));
  expect(remaining).toBeGreaterThan(0);
  for (const block of value.blocks as MiniAppTextBlock[]) {
   const count = Math.min(2000-block.text.length, remaining);
   block.text += 'x'.repeat(count); remaining -= count;
  }
  expect(remaining).toBe(0);
  const db = new PGlite();
  try {
   const bytes = async (document:MiniAppDocument) => Number((await db.query<{bytes:number}>(
    'SELECT octet_length($1::jsonb::text) AS bytes', [JSON.stringify(document)],
   )).rows[0]!.bytes);
   const persisted = await bytes(value);
   expect(Buffer.byteLength(JSON.stringify(value))).toBe(65530);
   expect(persisted).toBeGreaterThan(65536);
   expect(miniAppDocumentBytes(value)).toBe(persisted);
   expect(() => validateMiniAppDocument(value)).toThrow('invalid_output');
   const rawValue = () => ({title:value.title,blocks:value.blocks.map(block=>({
    ...block, citations:(block as MiniAppTextBlock).citations.map(({sourceId,quote})=>({sourceId,quote})),
   }))});
   expect(() => parse(rawValue(), source)).toThrow('invalid_output');
   const textBlock = value.blocks[0] as MiniAppTextBlock;
   textBlock.text = textBlock.text.slice(0,-(persisted-65536));
   expect(await bytes(value)).toBe(65536);
   expect(miniAppDocumentBytes(value)).toBe(65536);
   expect(validateMiniAppDocument(value)).toEqual(value);
   expect(parse(rawValue(),source)).toEqual(value);
   // PostgreSQL and JavaScript use the same escapes for permitted controls,
   // quotes, astral characters and Unicode line separators.
   textBlock.text = '正文\b\f\n\r\t\u0001\u000b"\\😀\u2028\u2029';
   expect(miniAppDocumentBytes(value)).toBe(await bytes(value));
  } finally { await db.close(); }
 });

 it('rejects PostgreSQL-incompatible NUL and unpaired surrogate strings before generation can succeed', () => {
  for (const forbidden of ['\u0000','\ud800','\udfff']) {
   for (const field of ['title','heading','text','prompt','option','explanation','front','back','item','quote']) {
    const value = raw(), bad = '无法存入数据库的字符串'+forbidden;
    if(field==='title')value.title=bad;
    else if(field==='heading')value.blocks[0]!.heading=bad;
    else if(field==='text')value.blocks[0]!.text=bad;
    else if(field==='prompt')value.blocks[1]!.prompt=bad;
    else if(field==='option')value.blocks[1]!.options=[bad,'另一个选项'];
    else if(field==='explanation')value.blocks[1]!.explanation=bad;
    else if(field==='front')value.blocks[2]!.front=bad;
    else if(field==='back')value.blocks[2]!.back=bad;
    else if(field==='item')value.blocks[3]!.items=[bad];
    else value.blocks[0]!.citations=[{sourceId:'s1',quote:bad}];
    expect(() => parse(value)).toThrow();
   }
   expect(() => normalizeConfig('mini_app',{...config,request:'应用'+forbidden})).toThrow();
   const base = parse(raw()); base.title += forbidden;
   expect(() => normalizeConfig('mini_app',{...config,baseDocument:base})).toThrow();
  }
 });
});
