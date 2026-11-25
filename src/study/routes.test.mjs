import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const source = await readFile(new URL('./routes.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { parseStudyRoute, studySetPath, materialPath } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const a = '11111111-1111-4111-8111-111111111111';
const b = 'ABCDEFAB-2222-4222-8222-222222222222';

test('old fixed/onboarding entries open the set list without inventing an entity', () => {
  for (const path of ['/platform/studysets', '/platform/onboarding?currentStep=studying', '/platform/studyset/main', '/platform/studyset/main/material/old']) {
    assert.deepEqual(parseStudyRoute(path), { kind: 'sets' });
  }
});
test('actual entity IDs survive direct links, trailing slashes and query strings', () => {
  assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}`), { kind: 'set', studySetId: a });
  assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/materials/`), { kind: 'materials', studySetId: a });
  assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/material/new`), { kind: 'material', studySetId: a });
  assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/material/${b}?x=1`), { kind: 'material', studySetId: a, materialId: b.toLowerCase() });
});
test('home, collection, material library and editor are independently addressable', () => {
  for (const path of ['/', '/platform', '/platform/']) assert.deepEqual(parseStudyRoute(path), {kind:'home'});
  assert.deepEqual(parseStudyRoute('/platform/studysets'), {kind:'sets'});
  assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/materials?upload=1`), {kind:'materials',studySetId:a});
  assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/material/${b}/note`), {kind:'material',studySetId:a,materialId:b.toLowerCase()});
  assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/materials/unknown`), {kind:'not-found'});
});
test('unsupported cloud tools have explicit unavailable routes and retain their set scope', () => {
  assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/study-plan`), { kind: 'plans', studySetId: a });
  assert.deepEqual(parseStudyRoute('/platform/calendar'), { kind: 'calendar' });
  assert.deepEqual(parseStudyRoute('/platform/local-data'), { kind: 'local-data' });
});
test('the account review center is addressable without inventing a learning set',()=>{
  assert.deepEqual(parseStudyRoute('/platform/review-center?filter=resumable'),{kind:'review-center'});
  assert.deepEqual(parseStudyRoute('/platform/review-center/unknown'),{kind:'not-found'});
});
test('malformed and external paths never become a fallback learning set', () => {
  for (const path of ['/platform/studyset/not-an-id', `/platform/studyset/${a}/material/main`, `//evil.test/platform/studyset/${a}`, 'https://evil.test/platform', `/platform/studyset/${a}/unknown`, `/platform/studyset/${a}/constructor`, `/platform/studyset/${a}/__proto__`, '/platform\\studysets', '/platform/studyset/%31bad']) {
    assert.deepEqual(parseStudyRoute(path), { kind: 'not-found' });
  }
});
test('path builders use validated IDs, including distinct same-title entities', () => {
  assert.equal(studySetPath(b), `/platform/studyset/${b.toLowerCase()}`);
  assert.equal(materialPath(a), `/platform/studyset/${a}/material/new`);
  assert.equal(materialPath(a, b), `/platform/studyset/${a}/material/${b.toLowerCase()}`);
  assert.throws(() => studySetPath('main'), TypeError);
  assert.throws(() => materialPath(a, '../other'), TypeError);
});

test('flashcards open in the selected set and accept resumable query links only at the supported path', () => {
  assert.deepEqual(parseStudyRoute(`/platform/studyset/${b}/flashcards/?flashcardDeck=${a}&flashcardSession=${a}`), { kind: 'flashcards', studySetId: b.toLowerCase() });
  assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/flashcards/create`), {kind:'redirect',path:`/platform/studyset/${a}/flashcards?flashcardView=create`});
  for (const suffix of ['/new', `/${a}`, '/extra/path']) {
    assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/flashcards${suffix}`), { kind: 'not-found' });
  }
});

test('remaining tools retain owned set identifiers and support stable creation and detail links',()=>{
  const expected={read:['reading','阅读'],highlights:['highlight','高亮'],'audio-recap-v2':['audio','音频回顾'],explainers:['video','视频讲解'],'assignment-grader':['assignment','作业批改'],'live-lecture':['recording','课堂录音'],'tutor-me':['tutor','小C辅导'],plugins:['plugin','教学插件'],arcade:['game','街机'],apps:['app','学习工具']};
  for(const [suffix,[tool,title]] of Object.entries(expected)){
    const root=`/platform/studyset/${a}/${suffix}`;
    assert.deepEqual(parseStudyRoute(root),{kind:'experience',tool,title,studySetId:a});
    assert.deepEqual(parseStudyRoute(root+'/create'),{kind:'redirect',path:root+'?view=create'});
    assert.deepEqual(parseStudyRoute(root+'/'+b+'/view'),{kind:'redirect',path:root+'?item='+b.toLowerCase()});
    assert.deepEqual(parseStudyRoute(root+'/not-a-uuid/view'),{kind:'not-found'});
    assert.deepEqual(parseStudyRoute(root+'/'+b+'/view/extra'),{kind:'not-found'});
  }
  assert.deepEqual(parseStudyRoute('/platform/settings'),{kind:'experience',tool:'settings',title:'设置'});
  assert.deepEqual(parseStudyRoute('/platform/apps'),{kind:'experience',tool:'app',title:'学习工具'});
  assert.deepEqual(parseStudyRoute('/platform/profile'),{kind:'redirect',path:'/platform/settings'});
  assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/practice/quiz/create`),{kind:'redirect',path:`/platform/studyset/${a}/practice?view=create`});
});
test('quizzes open in their selected set without accepting unsupported subroutes', () => {
  assert.deepEqual(parseStudyRoute(`/platform/studyset/${b}/practice/?from=library`), { kind: 'quizzes', studySetId: b.toLowerCase() });
  for (const suffix of ['/new', `/${a}`, '/attempts/unknown']) {
    assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/practice${suffix}`), { kind: 'not-found' });
  }
});

test('mistake notebook routes retain the real parent set and reject extra segments',()=>{assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/mistakes?quizId=${b}`),{kind:'mistakes',studySetId:a});assert.deepEqual(parseStudyRoute(`/platform/studyset/${a}/mistakes/extra`),{kind:'not-found'});});
