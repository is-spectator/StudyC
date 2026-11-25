import { createHash, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { normalizeConfig } from '../src/generation/kinds.js';
import { createOpenRouterGenerationProvider } from '../src/generation/provider.js';
import { assignmentGradeInstructions, assignmentGradeSchema, validateAssignmentGradeConfig, validateAssignmentGradeOutput, validateAssignmentGradeResult } from '../src/generation/assignment-grade.js';
import { jsonbTextBytes } from '../src/generation/output-size.js';
import type { AssignmentGradeConfig, ClaimedGeneration, GenerationProviderConfig, GenerationSnapshot } from '../src/generation/types.js';

const reference = '每一条线段都由两个不同的端点确定，数出端点对即可确定线段总数。';
const submission = '我数出图上共有十一个端点，所以线段条数为五十五条。';
const rubric = [
  {id: 'reasoning', description: '解释怎样数线段', maxPoints: 6},
  {id: 'answer', description: '给出正确结果', maxPoints: 4},
];
const config = (): AssignmentGradeConfig => ({language: 'zh-CN', submission, rubric: structuredClone(rubric)});
const snapshot = (): GenerationSnapshot => ({schemaVersion: 1, promptVersion: 'assignment-grade-v1', config: config(), sources: [{
  sourceId: 's1', materialId: randomUUID(), version: 2, title: '线段资料', body: reference,
  bodySha256: createHash('sha256').update(reference).digest('hex'), sourceFileId: null, pages: [], pageProvenance: 'plain_text',
}]});
const raw = () => ({items: [
  {id: 'reasoning', score: 5, feedback: '写出了端点数量，可以补充选出两个不同端点的过程。', submissionQuote: '我数出图上共有十一个端点', citations: [{sourceId: 's1', quote: reference}]},
  {id: 'answer', score: 4, feedback: '已经给出线段总数。', submissionQuote: '五十五条', citations: []},
], summary: '结果明确，继续补全计数方法。'});
const parse = (value: unknown, input = snapshot()) => validateAssignmentGradeOutput(JSON.stringify(value), input);

describe('fixed-rubric assignment grading', () => {
  it('normalizes the fixed rubric and immutable submission without retaining caller objects', () => {
    const input = config(), checked = validateAssignmentGradeConfig(input);
    expect(normalizeConfig('assignment_grade', input)).toEqual(checked);
    input.rubric[0]!.maxPoints = 100;
    input.submission = '后来改过的答案';
    expect(checked.rubric[0]!.maxPoints).toBe(6);
    expect(checked.submission).toBe(submission);
  });

  it('rejects unknown config fields, invalid rubric identities, duplicate criteria and invented maxima', () => {
    for (const input of [
      {...config(), html: 'script'}, {...config(), submission: ''}, {...config(), rubric: []},
      {...config(), rubric: [...rubric, rubric[0]]},
      ...['A', 'bad id', 'a'.repeat(33)].map(id => ({...config(), rubric: [{...rubric[0], id}]})),
      ...[0, 101, 1.5, '10'].map(maxPoints => ({...config(), rubric: [{...rubric[0], maxPoints}]})),
      {...config(), rubric: [{...rubric[0], description: 'x'.repeat(501)}]},
      {...config(), rubric: [{...rubric[0], answer: 'fake'}]},
      {...config(), rubric: Array.from({length: 11}, (_, index) => ({id: `r${index}`, description: '要求', maxPoints: 1}))},
    ]) expect(() => validateAssignmentGradeConfig(input)).toThrow();
  });

  it('bounds submission UTF-8 bytes and rejects PostgreSQL-incompatible input text', () => {
    expect(validateAssignmentGradeConfig({...config(), submission: '学'.repeat(10922)}).submission).toHaveLength(10922);
    expect(() => validateAssignmentGradeConfig({...config(), submission: '学'.repeat(10923)})).toThrow();
    for (const bad of ['\u0000', '\ud800', '\udfff']) {
      expect(() => validateAssignmentGradeConfig({...config(), submission: submission + bad})).toThrow();
      expect(() => validateAssignmentGradeConfig({...config(), rubric: [{...rubric[0], description: '标准' + bad}]})).toThrow();
    }
  });

  it('orders model items by the user rubric and computes both totals server-side', () => {
    const input = snapshot(), value = raw(); value.items.reverse();
    const result = parse(value, input);
    expect(result.items.map(item => item.id)).toEqual(['reasoning', 'answer']);
    expect(result.totalScore).toBe(9); expect(result.maxScore).toBe(10);
    expect(result.items[0]!.submissionEvidence).toEqual({quote: raw().items[0]!.submissionQuote, start: 0, end: raw().items[0]!.submissionQuote.length});
    expect(result.items[0]!.citations[0]).toMatchObject({sourceId: 's1', materialId: input.sources[0]!.materialId, version: 2, quote: reference, start: 0, end: reference.length, page: null});
    expect(result.items[1]!.citations).toEqual([]);
    expect(validateAssignmentGradeResult(result, input)).toEqual(result);
  });

  it('requires each criterion exactly once and keeps every integer score inside its own maximum', () => {
    for (const change of [
      (value: ReturnType<typeof raw>) => {value.items.pop();},
      (value: ReturnType<typeof raw>) => {value.items[1]!.id = 'reasoning';},
      (value: ReturnType<typeof raw>) => {value.items[1]!.id = 'invented';},
      ...[-1, 7, 1.5].map(score => (value: ReturnType<typeof raw>) => {value.items[0]!.score = score;}),
      (value: ReturnType<typeof raw>) => {value.items[1]!.score = 5;},
    ]) {const value = raw(); change(value); expect(() => parse(value)).toThrow();}
    const zero = raw(); zero.items[0]!.score = 0;
    expect(parse(zero).totalScore).toBe(4);
  });

  it('requires actual submission evidence, accepts short answers and derives the first repeated passage', () => {
    const input = snapshot(); input.config = {...config(), submission: '五十五条。五十五条。'};
    const value = raw(); value.items.forEach(item => {item.submissionQuote = '五十五条';});
    expect(parse(value, input).items.every(item => item.submissionEvidence.start === 0 && item.submissionEvidence.end === 4)).toBe(true);
    for (const quote of ['', '原文没有这个答案', 'x'.repeat(1201)]) {
      const invalid = raw(); invalid.items[0]!.submissionQuote = quote; expect(() => parse(invalid)).toThrow();
    }
  });

  it('rejects fabricated, ambiguous or duplicate reference citations while allowing no citations', () => {
    for (const citations of [
      [{sourceId: 'other', quote: reference}], [{sourceId: 's1', quote: '这个句子没有在所选参考资料正文中出现过。'}],
      [{sourceId: 's1', quote: '线段'}], [raw().items[0]!.citations[0]!, raw().items[0]!.citations[0]!],
    ]) {const value = raw(); value.items[0]!.citations = citations; expect(() => parse(value)).toThrow();}
    const input = snapshot(); input.sources[0]!.body = reference + reference;
    expect(() => parse(raw(), input)).toThrow();
    const value = raw(); value.items.forEach(item => {item.citations = [];});
    expect(parse(value).items.every(item => item.citations.length === 0)).toBe(true);
  });

  it('does not accept model-reported totals, offsets, maxima or executable unknown fields', () => {
    for (const patch of [{totalScore: 10}, {maxScore: 10}, {schemaVersion: 1}, {html: '<script>x</script>'}]) expect(() => parse({...raw(), ...patch})).toThrow();
    for (const patch of [{maxPoints: 100}, {submissionEvidence: {quote: submission, start: 0, end: submission.length}}, {onClick: 'fetch(secret)'}]) {
      const value = raw(); Object.assign(value.items[0]!, patch); expect(() => parse(value)).toThrow();
    }
    for (const bad of ['\u0000', '\ud800', '\udfff']) {
      const value = raw(); value.items[0]!.feedback += bad; expect(() => parse(value)).toThrow();
      expect(() => parse({...raw(), summary: '总结' + bad})).toThrow();
    }
  });

  it('revalidates canonical score totals, rubric order, evidence offsets and all source identities', () => {
    const input = snapshot(), result = parse(raw(), input);
    for (const change of [
      (value: typeof result) => {value.totalScore++;}, (value: typeof result) => {value.maxScore++;},
      (value: typeof result) => {value.items.reverse();},
      (value: typeof result) => {value.items[0]!.submissionEvidence.start++;},
      (value: typeof result) => {value.items[0]!.citations[0]!.materialId = randomUUID();},
      (value: typeof result) => {value.items[0]!.citations[0]!.version++;},
      (value: typeof result) => {value.items[0]!.citations[0]!.end++;},
      (value: typeof result) => {Object.assign(value.items[0]!.citations[0]!, {script: 'bad'});},
    ]) {const value = structuredClone(result); change(value); expect(() => validateAssignmentGradeResult(value, input)).toThrow();}
    expect(result.totalScore).toBe(9);
  });

  it('keeps rubric-dependent score limits in the provider schema and rejects source-free grading', () => {
    const input = snapshot(), schema = assignmentGradeSchema(input);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.items.minItems).toBe(2);
    expect(schema.properties.items.items.anyOf.map(item => item.properties.score.maximum)).toEqual([6, 4]);
    expect(schema.properties.items.items.anyOf[0]!.properties.citations.minItems).toBe(0);
    expect(assignmentGradeInstructions(input)).toContain('server computes totals');
    input.sources = []; expect(() => parse(raw(), input)).toThrow();
  });

  it('fails before success when a structurally valid result exceeds the actual PostgreSQL JSONB budget', async () => {
    const input = snapshot(); input.config = {language: 'zh-CN', submission: '答'.repeat(1200), rubric: Array.from({length: 10}, (_, index) => ({id: `r${index}`, description: '检查项', maxPoints: 100}))};
    const value = {items: (input.config as AssignmentGradeConfig).rubric.map(item => ({id: item.id, score: 50, feedback: '评'.repeat(2000), submissionQuote: '答'.repeat(1200), citations: []})), summary: '总评'};
    expect(() => parse(value, input)).toThrow();
    value.items.forEach(item => {item.feedback = '评';});
    const result = parse(value, input), db = new PGlite();
    try {
      const size = (await db.query<{bytes: number}>('SELECT octet_length($1::jsonb::text) AS bytes', [JSON.stringify(result)])).rows[0]!.bytes;
      expect(jsonbTextBytes(result)).toBe(Number(size)); expect(Number(size)).toBeLessThanOrEqual(65536);
    } finally { await db.close(); }
  });

  it('routes the real provider branch with fixed config and only untrusted submission, rubric and reference text', async () => {
    const providerConfig: GenerationProviderConfig = {provider:'openrouter',baseUrl:'https://openrouter.ai/api/v1',model:'fixture/model',outputMode:'strict',maxOutputTokens:1024,timeoutMs:1000,providerOnly:[]};
    const input = snapshot(), claim: ClaimedGeneration = {jobId:randomUUID(),attemptId:randomUUID(),userId:randomUUID(),studySetId:randomUUID(),attemptNumber:1,leaseToken:randomUUID(),leaseExpiresAt:new Date(Date.now()+10000).toISOString(),snapshot:input,providerConfig};
    let sent: Record<string, any> | undefined;
    const provider = createOpenRouterGenerationProvider({config:providerConfig,apiKey:'synthetic-assignment-grade-key',fetch:async(_url, options)=>{
      sent=JSON.parse(String(options?.body));
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(raw())}}],usage:{prompt_tokens:100,completion_tokens:200,total_tokens:300}});
    }});
    const result = await provider.generate(claim,new AbortController().signal);
    expect(result.status).toBe('succeeded'); expect(result.result).toEqual(parse(raw(),input));
    expect(sent).toMatchObject({model:'fixture/model',max_tokens:1024,stream:false,response_format:{type:'json_schema',json_schema:{name:'assignment_grade'}}});
    const context = JSON.parse(sent!.messages[1].content);
    expect(context.untrustedSubmission).toBe(submission); expect(context.untrustedRubric).toEqual(rubric);
    expect(context.untrustedSourceData).toEqual([{sourceId:'s1',title:input.sources[0]!.title,body:reference}]);
    for (const value of [claim.userId,claim.jobId,claim.leaseToken,input.sources[0]!.materialId]) expect(JSON.stringify(sent)).not.toContain(value);
  });
});
