import { useCallback, useRef, useState } from 'react';

interface UseFileDropOptions {
  onFilesDropped: (files: File[]) => void;
  onFilePathsDropped?: (paths: string[]) => void;
}

interface UseFileDropResult {
  isDragging: boolean;
  dragHandlers: {
    onDragOver: (e: React.DragEvent) => void;
    onDragEnter: (e: React.DragEvent) => void;
    onDragLeave: (e: React.DragEvent) => void;
    onDrop: (e: React.DragEvent) => void;
  };
}

function localFilePaths(uriList: string): string[] {
  const paths = new Set<string>();
  for (const line of uriList.split(/\r?\n/)) {
    const uri = line.trim();
    if (!/^file:\/\//i.test(uri)) continue;
    try {
      const url = new URL(uri);
      if (url.hostname || url.search || url.hash) continue;
      const path = decodeURIComponent(url.pathname);
      if (path === '/' || path.startsWith('//') || path.includes('\0')) continue;
      paths.add(/^\/[a-z]:\//i.test(path) ? path.slice(1) : path);
    } catch {
      // A malformed URI should not prevent the rest of the drop.
    }
  }
  return [...paths];
}

export function useFileDrop({
  onFilesDropped,
  onFilePathsDropped,
}: UseFileDropOptions): UseFileDropResult {
  const [isDragging, setIsDragging] = useState(false);
  const dragCountRef = useRef(0);

  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const onDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCountRef.current += 1;
    if (dragCountRef.current === 1) {
      setIsDragging(true);
    }
  }, []);

  const onDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCountRef.current -= 1;
    if (dragCountRef.current === 0) {
      setIsDragging(false);
    }
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      dragCountRef.current = 0;
      setIsDragging(false);
      const files = Array.from(e.dataTransfer.files);
      if (files.length > 0) {
        onFilesDropped(files);
        return;
      }
      const paths = localFilePaths(e.dataTransfer.getData('text/uri-list'));
      if (paths.length > 0) onFilePathsDropped?.(paths);
    },
    [onFilesDropped, onFilePathsDropped]
  );

  return {
    isDragging,
    dragHandlers: { onDragOver, onDragEnter, onDragLeave, onDrop },
  };
}
