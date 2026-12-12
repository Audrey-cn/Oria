const ctx = self as unknown as Worker;

ctx.onmessage = (event: MessageEvent) => {
  const data = event.data;
  if (data.type === 'render' && typeof data.content === 'string') {
    const html = `<div>${data.content}</div>`;
    ctx.postMessage({ type: 'result', html });
  }
};
