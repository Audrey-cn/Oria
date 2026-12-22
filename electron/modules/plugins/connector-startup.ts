// Rendering can start before the connector journal and owner store are ready.
// Never accept a package write in that window: rehydrate only sees committed owners.
type Gate = { ready: Promise<boolean>; finish: (ok: boolean) => void };
let current: Gate | undefined;

export function beginConnectorStartup() {
  current?.finish(false);
  let finish!: Gate['finish'];
  const ready = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  current = { ready, finish };
  return finish;
}

export function stopConnectorMutations() {
  current?.finish(false);
  current = { ready: Promise.resolve(false), finish: () => {} };
}

export async function connectorMutationsReady() {
  const gate = current;
  if (!gate) return true;
  return (await gate.ready) && current === gate;
}
