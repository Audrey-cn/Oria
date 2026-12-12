import { useCallback, useEffect } from 'react';
import type { ChangedFileItem } from '../changes-parsers';

interface UseChangesNavigationOptions {
  changedFiles: ChangedFileItem[];
  selectedChangeFile?: string;
  onSelectChangeFile: (filePath: string) => void;
}

export function useChangesNavigation({
  changedFiles,
  selectedChangeFile,
  onSelectChangeFile,
}: UseChangesNavigationOptions) {
  const selectedChangeIndex = changedFiles.findIndex(
    (item) => item.filePath === selectedChangeFile
  );
  const reviewPosition = selectedChangeIndex >= 0 ? selectedChangeIndex + 1 : 0;

  useEffect(() => {
    if (changedFiles.length === 0) return;
    if (selectedChangeFile && changedFiles.some((item) => item.filePath === selectedChangeFile))
      return;
    onSelectChangeFile(changedFiles[0].filePath);
  }, [changedFiles, onSelectChangeFile, selectedChangeFile]);

  const handleSelectRelativeChange = useCallback(
    (direction: -1 | 1) => {
      if (changedFiles.length === 0) return;
      const baseIndex = selectedChangeIndex >= 0 ? selectedChangeIndex : 0;
      const nextIndex = Math.max(0, Math.min(changedFiles.length - 1, baseIndex + direction));
      onSelectChangeFile(changedFiles[nextIndex].filePath);
    },
    [changedFiles, selectedChangeIndex, onSelectChangeFile]
  );

  return {
    selectedChangeIndex,
    reviewPosition,
    handleSelectRelativeChange,
  };
}
