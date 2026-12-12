import type { ChangedFileItem } from '../changes-parsers';

export interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  children: TreeNode[];
  file?: ChangedFileItem;
}

export function buildFileTree(files: ChangedFileItem[]): TreeNode[] {
  const root: TreeNode[] = [];
  for (const file of files) {
    const parts = file.filePath.split('/');
    let current = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isLast = i === parts.length - 1;
      const existingNode = current.find((n) => n.name === part && (!isLast ? n.isDir : !n.isDir));
      if (existingNode) {
        if (!isLast) current = existingNode.children;
        continue;
      }
      const node: TreeNode = {
        name: part,
        path: parts.slice(0, i + 1).join('/'),
        isDir: !isLast,
        children: [],
        file: isLast ? file : undefined,
      };
      current.push(node);
      if (!isLast) current = node.children;
    }
  }
  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const node of nodes) sortNodes(node.children);
  };
  sortNodes(root);
  return root;
}
