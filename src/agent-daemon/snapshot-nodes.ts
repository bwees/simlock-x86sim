import type { X86simElement, X86simSnapshot } from "./x86sim-agent.js";

const REF_PREFIX = "e";
const PINNED_REF = /^@?e(\d+)(?:-s\d+)?$/;
const STATUS_LAYER = "status";
const UNKNOWN_ROLE = "element";

interface RoleShape {
  readonly type: string;
  readonly role: string;
  readonly editable?: true;
}

const ROLE_SHAPES: Readonly<Record<string, RoleShape>> = {
  adjustable: { role: "adjustable", type: "Adjustable" },
  button: { role: "button", type: "Button" },
  cell: { role: "cell", type: "Cell" },
  checkbox: { role: "checkbox", type: "CheckBox" },
  element: { role: "other", type: "Other" },
  heading: { role: "heading", type: "Heading" },
  icon: { role: "icon", type: "Icon" },
  image: { role: "image", type: "Image" },
  link: { role: "link", type: "Link" },
  searchfield: { editable: true, role: "search", type: "SearchField" },
  secure: { editable: true, role: "text-field", type: "SecureTextField" },
  slider: { role: "slider", type: "Slider" },
  switch: { role: "switch", type: "Switch" },
  tab: { role: "tab", type: "Tab" },
  text: { role: "text", type: "StaticText" },
  textfield: { editable: true, role: "text-field", type: "TextField" },
  textview: { editable: true, role: "text-view", type: "TextView" },
  toggle: { role: "switch", type: "Toggle" },
};

export interface SnapshotRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SnapshotNode {
  readonly index: number;
  readonly ref: string;
  readonly depth: number;
  readonly type: string;
  readonly kind: string;
  readonly label?: string;
  readonly value?: string;
  readonly identifier?: string;
  readonly rect?: SnapshotRect;
  readonly enabled: boolean;
  readonly hittable: boolean;
  readonly selected?: boolean;
  readonly focused?: boolean;
  readonly checked?: boolean;
  readonly editable?: true;
  readonly bundleId?: string;
}

/** A node the daemon issued, with the x86sim ref that addresses the same element. */
export interface IssuedNode {
  readonly node: SnapshotNode;
  readonly x86simRef: string;
}

function shapeOf(role: string): RoleShape {
  return ROLE_SHAPES[role] ?? { role: role || UNKNOWN_ROLE, type: role || UNKNOWN_ROLE };
}

function rectOf(frame: X86simElement["frame"]): SnapshotRect | undefined {
  if (frame === undefined) return undefined;
  const [x, y, width, height] = frame;
  return { height, width, x, y };
}

export function refNumber(ref: string): number | undefined {
  const digits = PINNED_REF.exec(ref.trim())?.[1];
  return digits === undefined ? undefined : Number(digits);
}

export function isRef(value: string): boolean {
  return refNumber(value) !== undefined && value.trim().startsWith("@");
}

function issue(element: X86simElement, index: number): IssuedNode {
  const shape = shapeOf(element.role);
  const rect = rectOf(element.frame);
  return {
    node: {
      depth: 0,
      enabled: element.enabled ?? true,
      hittable: element.layer !== STATUS_LAYER,
      index,
      kind: shape.role,
      ref: `${REF_PREFIX}${index + 1}`,
      type: shape.type,
      ...(element.label === undefined ? {} : { label: element.label }),
      ...(element.value === undefined ? {} : { value: element.value }),
      ...(element.id === undefined ? {} : { identifier: element.id }),
      ...(rect === undefined ? {} : { rect }),
      ...(element.selected === undefined ? {} : { selected: element.selected }),
      ...(element.focused === undefined ? {} : { focused: element.focused }),
      ...(element.checked === undefined ? {} : { checked: element.checked }),
      ...(shape.editable === undefined ? {} : { editable: shape.editable }),
      ...(element.app === undefined ? {} : { bundleId: element.app }),
    },
    x86simRef: `@${element.ref}`,
  };
}

export function issueNodes(snapshot: X86simSnapshot, interactiveOnly: boolean): IssuedNode[] {
  return snapshot.elements
    .filter((element) => !interactiveOnly || element.layer !== STATUS_LAYER)
    .map(issue);
}

/** One line as the agent-device CLI prints a node of an interactive snapshot. */
export function nodeLine(node: SnapshotNode): string {
  const label = node.label ?? node.value ?? node.identifier;
  return [
    `@${node.ref}`,
    `[${node.kind}]`,
    ...(label === undefined ? [] : [JSON.stringify(label)]),
    ...(node.editable === true ? ["[editable]"] : []),
  ].join(" ");
}

export function nodeCenter(node: SnapshotNode): { readonly x: number; readonly y: number } | undefined {
  if (node.rect === undefined) return undefined;
  return {
    x: Math.round(node.rect.x + node.rect.width / 2),
    y: Math.round(node.rect.y + node.rect.height / 2),
  };
}
