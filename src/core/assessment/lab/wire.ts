// Detached response reader. JSON.parse handles syntax, the tree keeps
// occurrence counts so an escaped duplicate cannot silently replace a verdict.
import { parseTree, type Node } from "jsonc-parser";
import { holdsKey } from "../../learning/sourceRules";

export function wire(raw: string, limit = 65536) {
  if (typeof raw !== "string" || raw.length > limit) throw Error("Response too large");
  const value: unknown = JSON.parse(raw);
  const root = parseTree(raw);
  if (!root || root.type !== "object") throw Error("Expected a response object");
  if (holdsKey(Buffer.from(raw)) || holdsKey(Buffer.from(JSON.stringify(value)))) throw Error("Sensitive response");
  return root;
}

export function entries(node: Node) {
  if (node.type !== "object") throw Error("Expected an object");
  const fields = new Map<string, Node | null>();
  for (const property of node.children ?? []) {
    const [key, value] = property.children ?? [];
    if (!key || !value || typeof key.value !== "string") throw Error("Missing field");
    fields.set(key.value, fields.has(key.value) ? null : value);
  }
  return fields;
}

export function value(raw: string, node: Node) {
  return JSON.parse(raw.slice(node.offset, node.offset + node.length)) as unknown;
}

export function unique(node: Node) {
  if (node.type === "object") {
    for (const child of entries(node).values()) {
      if (!child) throw Error("Repeated field");
      unique(child);
    }
  } else if (node.type === "array") {
    for (const child of node.children ?? []) unique(child);
  }
}
