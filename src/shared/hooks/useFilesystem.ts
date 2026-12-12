import { useState, useCallback, useEffect, useRef } from 'react';

interface FileNode {
  name: string;
  path: string;
  isDirectory: boolean;
  children?: FileNode[];
  isExpanded?: boolean;
}

const electronAPI = typeof window === 'undefined' ? undefined : window.electronAPI?.filesystem;

export function useFilesystem(initialWorkspacePath?: string | null) {
  const [workspacePath, setWorkspacePath] = useState<string | null>(initialWorkspacePath ?? null);
  const [fileTree, setFileTree] = useState<FileNode[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string>('');
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const fileTreeRef = useRef(fileTree);
  const expandedPathsRef = useRef(expandedPaths);

  useEffect(() => {
    fileTreeRef.current = fileTree;
  }, [fileTree]);

  useEffect(() => {
    expandedPathsRef.current = expandedPaths;
  }, [expandedPaths]);

  const loadDirectory = useCallback(async (dirPath: string): Promise<FileNode[]> => {
    if (!electronAPI) return [];

    try {
      const nodes = await electronAPI.readDirectory(dirPath);
      return nodes.map((node: FileNode) => ({
        ...node,
        isExpanded: false,
      }));
    } catch {
      return [];
    }
  }, []);

  const selectWorkspace = useCallback(async () => {
    if (!electronAPI) return null;

    setIsLoading(true);
    try {
      const path = await electronAPI.selectWorkspace();
      if (path) {
        const rootNodes = await loadDirectory(path);
        setWorkspacePath(path);
        setFileTree(rootNodes);
        setExpandedPaths(new Set());
        setSelectedFile(null);
      }
      return path;
    } finally {
      setIsLoading(false);
    }
  }, [loadDirectory]);

  const updateTreeChildren = useCallback(
    (nodes: FileNode[], targetPath: string, children: FileNode[]): FileNode[] => {
      return nodes.map((node) => {
        if (node.path === targetPath) {
          return { ...node, children, isExpanded: true };
        }
        if (node.children) {
          return {
            ...node,
            children: updateTreeChildren(node.children, targetPath, children),
          };
        }
        return node;
      });
    },
    []
  );

  const resolveWorkspaceFilePath = useCallback(
    (filePath: string) => {
      if (!workspacePath) return filePath;
      const normalizedFile = filePath.replace(/\\/g, '/');
      const normalizedWorkspace = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '');
      if (
        normalizedFile === normalizedWorkspace ||
        normalizedFile.startsWith(`${normalizedWorkspace}/`)
      ) {
        return filePath;
      }
      const separator = workspacePath.includes('\\') ? '\\' : '/';
      return `${workspacePath.replace(/[\\/]+$/, '')}${separator}${filePath.replace(/^[\\/]+/, '')}`;
    },
    [workspacePath]
  );

  const toggleExpand = useCallback(
    async (path: string, isDirectory: boolean) => {
      if (!isDirectory) return;

      setExpandedPaths((prev) => {
        const next = new Set(prev);
        if (next.has(path)) {
          next.delete(path);
        } else {
          next.add(path);
        }
        return next;
      });

      if (!expandedPaths.has(path)) {
        const children = await loadDirectory(path);
        setFileTree((prev) => updateTreeChildren(prev, path, children));
      }
    },
    [expandedPaths, loadDirectory, updateTreeChildren]
  );

  const refreshWorkspace = useCallback(async () => {
    if (!workspacePath) return;

    setIsLoading(true);
    try {
      const rootNodes = await loadDirectory(workspacePath);
      setFileTree(rootNodes);
    } finally {
      setIsLoading(false);
    }
  }, [workspacePath, loadDirectory]);

  const readFile = useCallback(async (filePath: string) => {
    if (!electronAPI) return { success: false, content: '' };

    try {
      const result = await electronAPI.readFile(filePath);
      if (result.success) {
        setSelectedFile(filePath);
        setFileContent(result.content);
      }
      return result;
    } catch {
      return { success: false, content: '' };
    }
  }, []);

  const focusFile = useCallback(
    async (filePath: string) => {
      if (!workspacePath || !filePath) return;
      const targetPath = resolveWorkspaceFilePath(filePath);
      const normalizedWorkspace = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '');
      const normalizedTarget = targetPath.replace(/\\/g, '/');
      const relativePath = normalizedTarget.startsWith(`${normalizedWorkspace}/`)
        ? normalizedTarget.slice(normalizedWorkspace.length + 1)
        : normalizedTarget;
      const parts = relativePath.split('/').filter(Boolean);
      const directories = parts.slice(0, -1);
      const separator = workspacePath.includes('\\') ? '\\' : '/';

      let currentPath = workspacePath.replace(/[\\/]+$/, '');
      let nextTree = fileTreeRef.current;
      const nextExpandedPaths = new Set(expandedPathsRef.current);

      for (const directory of directories) {
        currentPath = `${currentPath}${separator}${directory}`;
        nextExpandedPaths.add(currentPath);
        const children = await loadDirectory(currentPath);
        nextTree = updateTreeChildren(nextTree, currentPath, children);
      }

      setExpandedPaths(nextExpandedPaths);
      setFileTree(nextTree);
      setSelectedFile(targetPath);
    },
    [loadDirectory, resolveWorkspaceFilePath, updateTreeChildren, workspacePath]
  );

  const writeFile = useCallback(async (filePath: string, content: string) => {
    if (!electronAPI) return { success: false };

    try {
      const result = await electronAPI.writeFile(filePath, content);
      if (result.success) {
        setFileContent(content);
      }
      return result;
    } catch {
      return { success: false };
    }
  }, []);

  useEffect(() => {
    if (workspacePath) {
      refreshWorkspace();
    }
  }, [workspacePath, refreshWorkspace]);

  useEffect(() => {
    if (!initialWorkspacePath || initialWorkspacePath === workspacePath) return;
    setWorkspacePath(initialWorkspacePath);
    setExpandedPaths(new Set());
    setSelectedFile(null);
  }, [initialWorkspacePath, workspacePath]);

  return {
    isAvailable: Boolean(electronAPI),
    workspacePath,
    setWorkspacePath,
    fileTree,
    isLoading,
    selectedFile,
    fileContent,
    expandedPaths,
    selectWorkspace,
    loadDirectory,
    toggleExpand,
    refreshWorkspace,
    readFile,
    focusFile,
    writeFile,
  };
}
