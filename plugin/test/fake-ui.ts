/**
 * Test doubles for the host `ui` library and `View`. They record a plain tree so render tests
 * can run in Node without the OpenCode Desktop runtime.
 */

export interface FakeNode {
  kind: string
  props: Record<string, any>
  children: any[]
}

export function createFakeUi(): any {
  const make = (kind: string) => (props: any = {}, children?: any[]): FakeNode => ({
    kind,
    props: props && typeof props === "object" ? props : {},
    children: children ?? [],
  })
  return {
    box: make("box"),
    row: make("row"),
    col: make("col"),
    frame: make("frame"),
    spacer: (props: any = {}) => ({ kind: "spacer", props, children: [] }),
    divider: (props: any = {}) => ({ kind: "divider", props, children: [] }),
    text: (content: any, props: any = {}) => ({ kind: "text", props: { ...props, content }, children: [] }),
    icon: (name: string, props: any = {}) => ({ kind: "icon", props: { ...props, name }, children: [] }),
    button: (props: any = {}) => ({ kind: "button", props, children: [] }),
    iconButton: (props: any = {}) => ({ kind: "iconButton", props, children: [] }),
    badge: (props: any = {}) => ({ kind: "badge", props, children: [] }),
    progressBar: (props: any = {}) => ({ kind: "progressBar", props, children: [] }),
    tabs: (props: any = {}) => ({ kind: "tabs", props, children: [] }),
    collapsible: (props: any, children?: any[]) => ({ kind: "collapsible", props, children: children ?? [] }),
    virtualList: (props: any = {}) => ({
      kind: "virtualList",
      props,
      children: Array.from({ length: Math.min(props.count ?? 0, 5000) }, (_, index) => props.renderRow?.(index)),
    }),
    segmented: (props: any = {}) => ({ kind: "segmented", props, children: [] }),
    pill: (props: any = {}) => ({ kind: "pill", props, children: [] }),
    select: (props: any = {}) => ({ kind: "select", props, children: [] }),
    checkbox: (props: any = {}) => ({ kind: "checkbox", props, children: [] }),
    loader: (props: any = {}) => ({ kind: "loader", props, children: [] }),
  }
}

export function createFakeView(overrides: { dark?: boolean; reducedMotion?: boolean } = {}): any {
  return {
    dark: overrides.dark ?? false,
    reducedMotion: overrides.reducedMotion ?? false,
    Memo: (_key: string, _version: any, build: () => any) => build(),
    Handler: (callback: any) => callback,
  }
}

export function collectText(node: any, out: string[] = []): string[] {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, out)
    return out
  }
  if (typeof node !== "object") return out
  const props = node.props ?? {}
  for (const field of ["content", "text", "title", "placeholder"]) {
    if (typeof props[field] === "string" || typeof props[field] === "number") out.push(String(props[field]))
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectText(child, out)
  }
  return out
}

export function visibleText(node: any): string {
  return collectText(node).join("\n")
}

export function findAll(node: any, predicate: (node: FakeNode) => boolean, out: FakeNode[] = []): FakeNode[] {
  if (!node || typeof node !== "object") return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out)
    return out
  }
  if (node.kind && predicate(node)) out.push(node)
  if (Array.isArray(node.children)) for (const child of node.children) findAll(child, predicate, out)
  return out
}
