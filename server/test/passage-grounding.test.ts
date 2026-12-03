import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createPassageGrounding } from '../src/generation/passage-grounding.js';
import { validatedCitations } from '../src/generation/learning-output.js';
import type { GenerationSnapshot } from '../src/generation/types.js';

const quote = '城市中的不透水路面会减少雨水下渗，并使暴雨期间的地表径流增加。';
const schema = { properties: { citations: { type: 'array', minItems: 1, maxItems: 3, items: { properties: { quote: { type: 'string' } } } } } };
function snapshot(bodies = [quote]): GenerationSnapshot {
  return { schemaVersion: 1, promptVersion: 'chat-answer-v1', config: { language: 'zh-CN', question: '影响？', history: [] },
    sources: bodies.map((body, i) => ({ sourceId: 's' + (i + 1), materialId: randomUUID(), version: 7, title: '资料', body,
      bodySha256: createHash('sha256').update(body).digest('hex'), sourceFileId: null, pageProvenance: 'plain_text', pages: [] })) };
}
describe('immutable passage references', () => {
  it('resolves only supplied IDs into original quotations, versions and offsets through the existing validator', () => {
    const task = snapshot(), grounding = createPassageGrounding(task, schema);
    const resolved = JSON.parse(grounding.resolve(JSON.stringify({ citations: [{ evidenceId: 's1-p1' }] })));
    expect(resolved.citations).toEqual([{ sourceId: 's1', quote }]);
    expect(validatedCitations(resolved.citations, task)).toEqual([{ sourceId: 's1', materialId: task.sources[0]!.materialId, version: 7, quote, start: 0, end: quote.length, page: null }]);
    expect(grounding.schema).toMatchObject({ properties: { citations: { minItems: 1, maxItems: 3, items: { properties: { evidenceId: { enum: ['s1-p1'] } } } } } });
    expect(JSON.stringify(grounding.sources)).not.toContain(task.sources[0]!.materialId);
  });
  it('keeps UTF-16 boundaries and unique quotations valid for Chinese, emoji and mixed line breaks', () => {
    const body = '开始的资料与例子'.repeat(74) + '😀\r\n' + quote + '结束的独特观察。'.repeat(90);
    const task = snapshot([body]), grounding = createPassageGrounding(task, schema);
    expect(grounding.hasEvidence).toBe(true);
    for (const passage of grounding.sources[0]!.passages) {
      expect(passage.text.length).toBeLessThanOrEqual(1200);
      expect(passage.text).not.toMatch(/[\uD800-\uDFFF]/u);
      const resolved = JSON.parse(grounding.resolve(JSON.stringify({ citations: [{ evidenceId: passage.evidenceId }] })));
      const [c] = validatedCitations(resolved.citations, task);
      expect(body.slice(c!.start, c!.end)).toBe(passage.text);
    }
  });
  it('never offers ambiguous repeated text as independently verifiable evidence', () => {
    const task = snapshot([quote.repeat(200)]), grounding = createPassageGrounding(task, schema);
    for (const passage of grounding.sources[0]!.passages) {
      const body = task.sources[0]!.body;
      expect(body.indexOf(passage.text)).toBe(body.lastIndexOf(passage.text));
    }
    expect(createPassageGrounding(snapshot(['很短']), schema).hasEvidence).toBe(false);
  });
  it('does not conflate identical text in different permitted materials', () => {
    const task = snapshot([quote, quote]), grounding = createPassageGrounding(task, schema);
    const resolved = JSON.parse(grounding.resolve(JSON.stringify({ citations: [{ evidenceId: 's2-p1' }] })));
    expect(validatedCitations(resolved.citations, task)[0]!.materialId).toBe(task.sources[1]!.materialId);
  });
  it.each([
    { evidenceId: 's3-p1' }, { evidenceId: 's1-p99' }, { evidenceId: 's1-p1', quote: '模型改写' },
    { sourceId: 's1', quote }, { evidenceId: 1 }, null,
  ])('rejects invented IDs, raw model quotations and extra fields (%#)', citation => {
    const grounding = createPassageGrounding(snapshot(), schema);
    expect(() => grounding.resolve(JSON.stringify({ citations: [citation] }))).toThrow('invalid_citation');
  });
});
