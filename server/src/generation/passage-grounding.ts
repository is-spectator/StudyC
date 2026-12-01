import {validateRetrievedSource} from './retrieval-snapshot.js';
import type { GenerationSnapshot } from './types.js';

type Passage = { evidenceId: string; sourceId: string; quote: string };
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const minimum = (s: string) => Array.from(s.replace(/\s/gu, '')).length >= 12;
const boundary = (body: string, index: number) => index > 0 && index < body.length
  && /[\uDC00-\uDFFF]/.test(body[index]!) ? index - 1 : index;

/** Only slices of the immutable source snapshot can become evidence. This is
 * passage labelling of the same bounded input, not retrieval or extra sources. */
export function createPassageGrounding(snapshot: GenerationSnapshot, schema: unknown) {
  const passages: Passage[] = [];
  const sources = snapshot.sources.map(source => {
    const items: { evidenceId: string; text: string }[] = [], seen = new Set<string>();
    if(source.retrieval){
      for(const segment of validateRetrievedSource(source).segments){const quote=source.body.slice(segment.contextStart,segment.contextEnd);const evidenceId=`${source.sourceId}-p${items.length+1}`;items.push({evidenceId,text:quote});passages.push({evidenceId,sourceId:source.sourceId,quote})}
      return {sourceId:source.sourceId,title:source.title,passages:items};
    }
    for (let start = 0; start < source.body.length;) {
      let end = boundary(source.body, Math.min(source.body.length, start + 600));
      if (source.body.length - end < 24) end = source.body.length;
      let from = start, to = end, quote = source.body.slice(from, to);
      // Expand repeated/short chunks using their actual neighbours, never patch
      // a model-written quotation or search for a similar sentence.
      while ((!minimum(quote) || source.body.indexOf(quote) !== source.body.lastIndexOf(quote)) && to - from < 1100) {
        const nextFrom = boundary(source.body, Math.max(0, from - 100));
        const nextTo = boundary(source.body, Math.min(source.body.length, to + 100));
        if (nextFrom === from && nextTo === to || nextTo - nextFrom > 1200) break;
        from = nextFrom; to = nextTo; quote = source.body.slice(from, to);
      }
      if (minimum(quote) && quote.length <= 1200 && source.body.indexOf(quote) === source.body.lastIndexOf(quote) && !seen.has(quote)) {
        const evidenceId = `${source.sourceId}-p${items.length + 1}`;
        items.push({ evidenceId, text: quote }); passages.push({ evidenceId, sourceId: source.sourceId, quote }); seen.add(quote);
      }
      start = end;
    }
    return { sourceId: source.sourceId, title: source.title, passages: items };
  });
  const byId = new Map(passages.map(p => [p.evidenceId, p]));
  const evidenceSchema = { type: 'object', additionalProperties: false, required: ['evidenceId'],
    properties: { evidenceId: { type: 'string', enum: [...byId.keys()] } } };
  function replaceCitationSchema(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(replaceCitationSchema);
    if (!record(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key,
      key === 'citations' && record(child) && child.type === 'array'
        ? { ...child, items: evidenceSchema } : replaceCitationSchema(child)]));
  }
  function resolve(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(resolve);
    if (!record(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => {
      if (key !== 'citations') return [key, resolve(child)];
      if (!Array.isArray(child)) throw new Error('invalid_citation');
      return [key, child.map(c => {
        if (!record(c) || Object.keys(c).join(',') !== 'evidenceId' || typeof c.evidenceId !== 'string') throw new Error('invalid_citation');
        const evidence = byId.get(c.evidenceId);
        if (!evidence) throw new Error('invalid_citation');
        return { sourceId: evidence.sourceId, quote: evidence.quote };
      })];
    }));
  }
  return { sources, hasEvidence: byId.size > 0, schema: replaceCitationSchema(schema),
    resolve(content: string): string { return JSON.stringify(resolve(JSON.parse(content))); } };
}
