// Keep default Mermaid layouts on dagre/cytoscape and omit elkjs' large worker
// payload. A flowchart-elk render reaches this class and fails with this message.
export default class ElkStub {
  async layout() {
    throw new Error(
      'flowchart-elk is unavailable in this renderer build because elkjs was omitted to meet the asset budget; use a non-ELK Mermaid diagram.'
    );
  }
}
