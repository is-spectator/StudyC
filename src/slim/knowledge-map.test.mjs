import test from 'node:test';
import assert from 'node:assert/strict';
import {
  knowledgeRoot,
  knowledgeSource,
  nodeById,
  parentById,
  getKnowledgePath,
  isKnowledgeBranch,
} from './knowledge/primary-math.ts';

test('the catalogue keeps all 434 knowledge points reachable through seven topics', () => {
  assert.deepEqual(knowledgeRoot.children.map(node => node.label), [
    '数的认识', '加减乘除', '数量关系', '图形与空间', '测量', '数据与可能性', '规律与推理',
  ]);
  const seen = new Set();
  let leaves = 0;
  let branches = 0;
  function visit(node) {
    assert.match(node.id, /^[a-z][a-z0-9-]*$/);
    assert.ok(!seen.has(node.id), `Duplicate or cyclic node: ${node.id}`);
    seen.add(node.id);
    assert.equal(nodeById.get(node.id), node);
    assert.ok(node.label.trim(), `${node.id} has a visible label`);
    if (isKnowledgeBranch(node)) {
      branches++;
      assert.ok(node.children.length >= 2 && node.children.length <= 8, `${node.id} remains browsable without an overloaded level`);
      for (const child of node.children) {
        assert.equal(parentById.get(child.id), node.id);
        visit(child);
      }
    } else {
      leaves++;
      for (const field of ['learn', 'canDo', 'flag', 'origin', 'sourceName', 'volume']) {
        assert.equal(typeof node[field], 'string', `${node.id}.${field}`);
        assert.ok(node[field].trim(), `${node.id}.${field} is not empty`);
      }
      assert.ok(!('mastery' in node) && !('progress' in node) && !('evidenceCount' in node), 'the catalogue does not fabricate personal learning evidence');
    }
  }
  visit(knowledgeRoot);
  assert.equal(leaves, 434);
  assert.equal(branches, 152); // Includes the synthetic 小学数学 root.
  assert.equal(seen.size, nodeById.size);
  assert.equal(parentById.size, seen.size - 1);
  assert.ok(!parentById.has(knowledgeRoot.id));
});

test('geometry retains stable knowledge IDs, distinctions and a complete return path', () => {
  const segment = nodeById.get('math-2a-u01-04');
  assert.equal(segment.label, '认识线段');
  assert.match(segment.learn, /两个端点/);
  const path = getKnowledgePath(segment.id);
  assert.deepEqual(path.map(node => node.label), ['小学数学', '图形与空间', '线与角', '认识线', '认识线段']);
  for (let index = 1; index < path.length; index++) {
    assert.ok(path[index - 1].children.includes(path[index]), 'each breadcrumb is an actual ancestor');
  }
  assert.equal(nodeById.get('math-4a-u03-01').label, '比较三种线');
  assert.match(nodeById.get('studyc-geometry-line').learn, /没有端点/);
  assert.match(nodeById.get('studyc-geometry-ray').learn, /一个端点/);
  assert.deepEqual(getKnowledgePath('root'), [knowledgeRoot]);
  assert.deepEqual(getKnowledgePath('missing-point'), []);
});

test('reference provenance and authored supplements remain distinguishable', () => {
  assert.equal(knowledgeSource, 'https://github.com/bewho/China-K12-knowledge-taxonomy');
  const leaves = [...nodeById.values()].filter(node => !isKnowledgeBranch(node));
  const supplements = leaves.filter(node => node.origin === 'StudyC 自编');
  assert.equal(supplements.length, 4);
  for (const node of supplements) {
    assert.match(node.flag, /草稿/);
    assert.equal(node.volume, '不绑定册次');
  }
  assert.equal(leaves.filter(node => node.origin === 'tokenmap / bewho').length, 430);
  assert.ok(leaves.some(node => node.flag === '版本待核'), 'unreviewed source nodes remain labelled');
});
