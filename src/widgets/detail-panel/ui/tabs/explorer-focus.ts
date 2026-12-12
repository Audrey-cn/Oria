type ExplorerFocusable = Pick<HTMLButtonElement, 'dataset' | 'focus'>;

export function focusExplorerOrigin(
  elements: Iterable<ExplorerFocusable>,
  datasetKey: string,
  stableId: string
) {
  const target = Array.from(elements).find((element) => element.dataset[datasetKey] === stableId);
  target?.focus();
  return Boolean(target);
}
