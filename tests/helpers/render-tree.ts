// Host-only contract tests inspect props (including callbacks) without a layout engine.
// Use Testing Library instead when focus, events or DOM behaviour is the contract.
import type { ReactElement } from 'react';
import { createRoot, type RootOptions, type TestInstance } from 'test-renderer';

export { act } from 'react';

type Match = (node: HostNode) => boolean;
const nodes = new WeakMap<TestInstance, HostNode>();

function byProps(props: Record<string, unknown>): Match {
  const entries = Object.entries(props);
  return (node) => entries.every(([key, value]) => node.props[key] === value);
}

export class HostNode {
  private constructor(private readonly host: TestInstance) {}

  static from(host: TestInstance): HostNode {
    let node = nodes.get(host);
    if (!node) {
      node = new HostNode(host);
      nodes.set(host, node);
    }
    return node;
  }

  get type() {
    return this.host.type;
  }
  get props() {
    return this.host.props;
  }
  get parent(): HostNode | null {
    return this.host.parent ? HostNode.from(this.host.parent) : null;
  }
  get children(): (HostNode | string)[] {
    return this.host.children.map((child) =>
      typeof child === 'string' ? child : HostNode.from(child)
    );
  }

  findAll(match: Match) {
    return this.host
      .queryAll((host) => match(HostNode.from(host)), { includeSelf: true })
      .map(HostNode.from);
  }

  find(match: Match) {
    const results = this.findAll(match);
    if (results.length !== 1) {
      throw new Error(`Expected one matching host element, found ${results.length}`);
    }
    return results[0];
  }

  findByProps(props: Record<string, unknown>) {
    return this.find(byProps(props));
  }
  findAllByProps(props: Record<string, unknown>) {
    return this.findAll(byProps(props));
  }
  findByType(type: string) {
    return this.find((node) => node.type === type);
  }
  findAllByType(type: string) {
    return this.findAll((node) => node.type === type);
  }
}

export function create(element: ReactElement, options?: RootOptions) {
  const tree = createRoot({ createRefValue: () => null, ...options });
  tree.render(element);
  return {
    root: HostNode.from(tree.container),
    update: tree.render,
    unmount: tree.unmount,
    toJSON() {
      const children = tree.container.toJSON()?.children ?? [];
      return children.length > 1 ? children : (children[0] ?? null);
    },
  };
}

export type RenderedTree = ReturnType<typeof create>;
