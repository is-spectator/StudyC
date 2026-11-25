import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthApiError } from '../auth/api.ts';
import { createExperienceApi, createMaterialVersionApi } from './experience/api.ts';

const setId = 'a1111111-1111-4111-8111-111111111111';
const otherSetId = 'b2222222-2222-4222-8222-222222222222';
const materialId = 'c3333333-3333-4333-8333-333333333333';
const recordId = 'd4444444-4444-4444-8444-444444444444';
const otherId = 'e5555555-5555-4555-8555-555555555555';
const requestId = 'f6666666-6666-4666-8666-666666666666';
const time = '2026-11-25T03:04:05.000Z';
const later = '2026-11-25T03:05:06.000Z';
const source = { materialId, title: '点与线段', body: '开头\n点与线段😀\n末尾', version: 2 };
const audioData = { status: 'pending_configuration', format: 'summary', language: 'zh-CN', speed: 1 };
const videoData = { status: 'pending_configuration', style: 'slides', durationSeconds: 60, language: 'zh-CN' };
const assignmentData = { status: 'draft', rubric: '写清推理过程与结论。', submission: '先确定两个端点，再计数。' };
const recordingData = { status: 'pending_configuration', notes: '课堂里的问题', consent: true };
const entry = (kind = 'audio', data = audioData, overrides = {}) => ({
  id: recordId, studySetId: setId, kind, title: '复习记录', data, sources: [source], version: 3,
  createdAt: time, updatedAt: time, archivedAt: null, ...overrides,
});
const invalidResponse = error => error instanceof AuthApiError && error.code === 'invalid_response' && error.status === 502;
const abortError = error => error instanceof Error && error.name === 'AbortError';
const root = '/v1/study/experiences';
const versionRoot = `/v1/study/sets/${setId}/materials/${materialId}/versions`;

// Responses pass through the actual exported API and its authenticated transport
// contract; fixtures stand in only for the remote server response.
test('media responses cannot fabricate ready outputs, players or assignment scores', async () => {
  const valid = [entry(), entry('video', videoData), entry('assignment', assignmentData), entry('recording', recordingData)];
  for (const record of valid) {
    assert.deepEqual(await createExperienceApi(async () => ({ record })).get(recordId), record);
  }
  const fabricated = [
    entry('audio', { ...audioData, status: 'ready' }),
    entry('audio', { ...audioData, audioUrl: 'https://media.invalid/generated.mp3' }),
    entry('audio', { ...audioData, durationSeconds: 180 }),
    entry('video', { ...videoData, status: 'succeeded' }),
    entry('video', { ...videoData, videoUrl: 'https://media.invalid/generated.mp4' }),
    entry('assignment', { ...assignmentData, score: 100 }),
    entry('assignment', { ...assignmentData, feedback: '全对' }),
    entry('recording', { ...recordingData, status: 'recorded' }),
    entry('recording', { ...recordingData, recordingUrl: 'https://media.invalid/lesson.webm' }),
  ];
  for (const record of fabricated) {
    await assert.rejects(createExperienceApi(async () => ({ record })).get(recordId), invalidResponse);
  }
});

test('a highlight must quote the exact UTF-16 slice of its one saved source', async () => {
  const quote = '点与线段😀', start = source.body.indexOf(quote), end = start + quote.length;
  const highlight = entry('highlight', { materialId, start, end, quote, color: 'yellow', note: '记住端点' });
  assert.deepEqual((await createExperienceApi(async () => ({ record: highlight })).get(recordId)).sources, [source]);
  const mismatches = [
    { ...highlight, data: { ...highlight.data, start: start + 1 } },
    { ...highlight, data: { ...highlight.data, end: end + 1 } },
    { ...highlight, data: { ...highlight.data, quote: '并非原文' } },
    { ...highlight, data: { ...highlight.data, materialId: otherId } },
    { ...highlight, sources: [{ ...source, body: '内容已经发生变化' }] },
    { ...highlight, sources: [source, { ...source }] },
  ];
  for (const record of mismatches) {
    await assert.rejects(createExperienceApi(async () => ({ record })).get(recordId), invalidResponse);
  }
});

test('reading positions and source metadata are validated before becoming readable content', async () => {
  const reading = entry('reading', { body: source.body, position: source.body.length });
  assert.equal((await createExperienceApi(async () => ({ record: reading })).get(recordId)).data.position, source.body.length);
  for (const record of [
    { ...reading, data: { ...reading.data, position: source.body.length + 1 } },
    { ...reading, data: { ...reading.data, position: 0.5 } },
    { ...reading, sources: [] },
    { ...reading, studySetId: null },
    { ...reading, sources: [{ ...source, version: 0 }] },
    { ...reading, sources: [{ ...source, body: '\uD800' }] },
  ]) {
    await assert.rejects(createExperienceApi(async () => ({ record })).get(recordId), invalidResponse);
  }
});

test('list filters preserve their query values and malformed identifiers cannot inject extra scope', async () => {
  const calls = [], controller = new AbortController();
  const archived = entry('audio', audioData, { archivedAt: later });
  const api = createExperienceApi(async (path, options) => {
    calls.push({ path, options });
    return { items: [archived], nextCursor: otherId };
  });
  const result = await api.list({ kind: 'audio', studySetId: setId, cursor: otherId, archived: true }, controller.signal);
  const url = new URL(calls[0].path, 'http://local');
  assert.equal(url.pathname, root);
  assert.deepEqual([...url.searchParams], [['archived', '1'], ['kind', 'audio'], ['setId', setId], ['cursor', otherId]]);
  assert.equal(calls[0].options.signal, controller.signal);
  assert.equal(result.nextCursor, otherId);
  assert.deepEqual(result.items, [archived]);
  for (const input of [{ studySetId: `${setId}&setId=${otherSetId}` }, { cursor: '../auth/web/session' }, { kind: 'audio&limit=100' }]) {
    await assert.rejects(api.list(input), TypeError);
  }
  assert.equal(calls.length, 1, 'rejected filters never reach transport');
});

test('list, detail and create reject records from a different requested kind, set or identifier', async () => {
  for (const record of [entry('video', videoData), entry('audio', audioData, { studySetId: otherSetId })]) {
    const api = createExperienceApi(async () => ({ items: [record], nextCursor: null }));
    await assert.rejects(api.list({ kind: 'audio', studySetId: setId }), invalidResponse);
  }
  await assert.rejects(createExperienceApi(async () => ({ record: entry('audio', audioData, { id: otherId }) })).get(recordId), invalidResponse);
  const input = { clientRequestId: requestId, kind: 'audio', studySetId: setId, title: '复习记录', sourceMaterialIds: [materialId], data: audioData };
  for (const record of [entry('video', videoData), entry('audio', audioData, { studySetId: otherSetId })]) {
    await assert.rejects(createExperienceApi(async () => ({ record, replayed: false })).create(input), invalidResponse);
  }
});

test('archived listings cannot masquerade as active records and archive/restore preserve expected versions', async () => {
  const archived = entry('audio', audioData, { archivedAt: later, version: 4 });
  const restored = entry('audio', audioData, { version: 5, updatedAt: later });
  const calls = [], controller = new AbortController();
  const api = createExperienceApi(async (path, options) => {
    calls.push({ path, options });
    return { record: options.method === 'DELETE' ? archived : restored };
  });
  assert.deepEqual(await api.archive(recordId, { version: 3 }, controller.signal), archived);
  assert.deepEqual(await api.restore(recordId, { version: 4 }, controller.signal), restored);
  assert.deepEqual(calls.map(({ path, options }) => [path, options.method, options.body]), [
    [`${root}/${recordId}`, 'DELETE', { version: 3 }],
    [`${root}/${recordId}/restore`, 'POST', { version: 4 }],
  ]);
  assert.ok(calls.every(call => call.options.signal === controller.signal));
  await assert.rejects(createExperienceApi(async () => ({ items: [entry()], nextCursor: null })).list({ archived: true }), invalidResponse);
  await assert.rejects(createExperienceApi(async () => ({ items: [archived], nextCursor: null })).list({ archived: false }), invalidResponse);
  await assert.rejects(createExperienceApi(async () => ({ record: entry() })).archive(recordId, { version: 3 }), invalidResponse);
  await assert.rejects(createExperienceApi(async () => ({ record: archived })).restore(recordId, { version: 4 }), invalidResponse);
});

test('a cancelled caller never accepts late record or restored-material success', async () => {
  const already = new AbortController(); already.abort();
  await assert.rejects(createExperienceApi(async () => assert.fail('cancelled transport')).get(recordId, already.signal), abortError);
  const late = new AbortController();
  let release, started;
  const begin = new Promise(resolve => { started = resolve; });
  const pending = createExperienceApi(async () => { started(); return new Promise(resolve => { release = resolve; }); }).get(recordId, late.signal);
  await begin; late.abort(); release({ record: entry() });
  await assert.rejects(pending, abortError);
  const cancelledRestore = new AbortController();
  const versions = createMaterialVersionApi(async () => { cancelledRestore.abort(); return { material: restoredMaterial(), replayed: false }; }, setId, materialId);
  await assert.rejects(versions.restore(2, { version: 9, clientRequestId: requestId }, cancelledRestore.signal), abortError);
});

test('an ambiguous creation failure leaves explicit replay IDs and source input unchanged without automatic retry', async () => {
  const calls = [], input = { clientRequestId: requestId, kind: 'audio', studySetId: setId, title: '复习记录', sourceMaterialIds: [materialId], data: { ...audioData } };
  const original = structuredClone(input);
  const api = createExperienceApi(async (path, options) => {
    calls.push({ path, options: structuredClone({ method: options.method, body: options.body }) });
    if (calls.length === 1) throw new AuthApiError('connection_lost', '合成断线');
    return { record: entry(), replayed: true };
  });
  await assert.rejects(api.create(input), error => error.code === 'connection_lost');
  assert.equal(calls.length, 1, 'a failed write is not automatically retried');
  assert.deepEqual(await api.create(input), entry());
  assert.deepEqual(input, original);
  assert.deepEqual(calls.map(call => call.options.body), [original, original]);
  assert.ok(calls.every(call => call.path === root && call.options.method === 'POST'));
});

const historical = (overrides = {}) => ({ version: 2, title: '旧版本', recordedAt: time, isBaseline: true, materialId, studySetId: setId, body: '旧正文\n仍保留', ...overrides });
const restoredMaterial = (overrides = {}) => ({ id: materialId, studySetId: setId, title: '旧版本', body: '旧正文\n仍保留', format: 'plain_text', version: 10, createdAt: time, updatedAt: later, ...overrides });
test('historical material reads retain their selected version and reject foreign or mismatched history', async () => {
  const calls = [], controller = new AbortController();
  const api = createMaterialVersionApi(async (path, options) => {
    calls.push({ path, options });
    if (path.includes('?')) return { currentVersion: 9, items: [{ version: 2, title: '旧版本', recordedAt: time, isBaseline: true }], nextCursor: null };
    return { historicalVersion: historical() };
  }, setId, materialId);
  assert.equal((await api.list('3', controller.signal)).currentVersion, 9);
  assert.deepEqual(await api.get(2, controller.signal), historical());
  assert.equal(calls[0].path, `${versionRoot}?cursor=3`);
  assert.equal(calls[1].path, `${versionRoot}/2`);
  assert.ok(calls.every(call => call.options.signal === controller.signal));
  for (const response of [historical({ version: 3 }), historical({ materialId: otherId }), historical({ studySetId: otherSetId })]) {
    await assert.rejects(createMaterialVersionApi(async () => ({ historicalVersion: response }), setId, materialId).get(2), invalidResponse);
  }
});

test('restoration targets the historical version while preserving the current version and request ID for replay', async () => {
  const calls = [], input = { version: 9, clientRequestId: requestId };
  const api = createMaterialVersionApi(async (path, options) => {
    calls.push({ path, options });
    return { material: restoredMaterial(), replayed: calls.length > 1 };
  }, setId, materialId);
  assert.deepEqual(await api.restore(2, input), { material: restoredMaterial(), replayed: false });
  assert.deepEqual(await api.restore(2, input), { material: restoredMaterial(), replayed: true });
  assert.deepEqual(calls.map(call => [call.path, call.options.method, call.options.body]), [
    [`${versionRoot}/2/restore`, 'POST', { version: 9, clientRequestId: requestId }],
    [`${versionRoot}/2/restore`, 'POST', { version: 9, clientRequestId: requestId }],
  ]);
  for (const material of [restoredMaterial({ id: otherId }), restoredMaterial({ studySetId: otherSetId })]) {
    await assert.rejects(createMaterialVersionApi(async () => ({ material, replayed: false }), setId, materialId).restore(2, input), invalidResponse);
  }
  assert.deepEqual(input, { version: 9, clientRequestId: requestId });
});
