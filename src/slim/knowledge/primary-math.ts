import dataset from './primary-math.json' with { type: 'json' };

export interface KnowledgeBranch {
  id: string;
  label: string;
  children: KnowledgeNode[];
}

export interface KnowledgeLeaf {
  id: string;
  label: string;
  learn: string;
  canDo: string;
  flag: string;
  origin: string;
  sourceName: string;
  volume: string;
}

export type KnowledgeNode = KnowledgeBranch | KnowledgeLeaf;

/** A shared subject catalogue, independent of a child's learning evidence. */
export const knowledgeRoot: KnowledgeBranch = {
  id: 'root',
  label: '小学数学',
  children: dataset.topics as KnowledgeBranch[],
};

export const knowledgeSource = dataset.source;

export function isKnowledgeBranch(node: KnowledgeNode): node is KnowledgeBranch {
  return 'children' in node;
}

export const nodeById = new Map<string, KnowledgeNode>();
export const parentById = new Map<string, string>();

function indexNode(node: KnowledgeNode, parentId?: string): void {
  if (nodeById.has(node.id)) throw new Error(`Duplicate knowledge node: ${node.id}`);
  nodeById.set(node.id, node);
  if (parentId) parentById.set(node.id, parentId);
  if (isKnowledgeBranch(node)) {
    for (const child of node.children) indexNode(child, node.id);
  }
}

indexNode(knowledgeRoot);

/** Includes the root and the requested node; unknown IDs have no path. */
export function getKnowledgePath(id: string): KnowledgeNode[] {
  const path: KnowledgeNode[] = [];
  let node = nodeById.get(id);
  while (node) {
    path.unshift(node);
    const parentId = parentById.get(node.id);
    node = parentId ? nodeById.get(parentId) : undefined;
  }
  return path;
}
