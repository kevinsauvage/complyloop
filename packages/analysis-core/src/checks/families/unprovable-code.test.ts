import { describe, expect, it } from "vitest";

import { parseSource } from "../../parse";
import type { AccessibilityCheck } from "../../types";
import { newWindowOnloadCheck } from "./behavior";
import {
  autocompletePurposeCheck,
  fieldsetLegendCheck,
  inputLabelCheck,
} from "./forms";
import { videoCaptionCheck } from "./media";
import { buttonNameCheck, tabNameCheck } from "./names";
import {
  duplicateIdCheck,
  emptyThCheck,
  headingOrderCheck,
  listStructureCheck,
} from "./structure";

type Verdict = "ok" | "warning" | "violation";

function verdict(check: AccessibilityCheck, code: string): Verdict {
  const kinds = check
    .run(parseSource("test.tsx", code))
    .map((finding) => finding.kind);
  if (kinds.includes("violation")) return "violation";
  return kinds.length > 0 ? "warning" : "ok";
}

const jsx = (body: string) => `const A = () => (<>${body}</>);`;

const CASES: Array<[AccessibilityCheck, string, Verdict, string]> = [
  [
    inputLabelCheck,
    "wrapping label",
    "ok",
    jsx("<label>Name <input /></label>"),
  ],
  [
    inputLabelCheck,
    "empty wrapping label",
    "violation",
    jsx("<label><input /></label>"),
  ],
  [
    inputLabelCheck,
    "label component",
    "ok",
    jsx('<Label htmlFor="n">Name</Label><input id="n" />'),
  ],
  [
    inputLabelCheck,
    "useId pair",
    "ok",
    "function A() { const id = useId(); return <><label htmlFor={id}>N</label><input id={id} /></>; }",
  ],
  [
    inputLabelCheck,
    "same variable name in another component",
    "warning",
    "function A() { return <label htmlFor={id}>N</label>; } function B() { return <input id={id} />; }",
  ],
  [inputLabelCheck, "title", "ok", jsx('<input title="Name" />')],
  [
    inputLabelCheck,
    "form item component",
    "warning",
    jsx("<FormItem><input /></FormItem>"),
  ],
  [
    inputLabelCheck,
    "no label",
    "violation",
    jsx("<Card><div><input /></div></Card>"),
  ],

  [
    headingOrderCheck,
    "two components",
    "ok",
    "const A = () => <h1>a</h1>; const B = () => <h4>b</h4>;",
  ],
  [
    headingOrderCheck,
    "ternary branches",
    "ok",
    jsx("{x ? <h1>a</h1> : <h3>b</h3>}"),
  ],
  [
    headingOrderCheck,
    "early return",
    "ok",
    "function A() { if (x) return <h1>a</h1>; return <h3>b</h3>; }",
  ],
  [
    headingOrderCheck,
    "component between",
    "warning",
    jsx("<h1>a</h1><Section /><h3>b</h3>"),
  ],
  [
    headingOrderCheck,
    "optional heading between",
    "warning",
    jsx("<h1>a</h1>{x && <h2>b</h2>}<h3>c</h3>"),
  ],
  [
    headingOrderCheck,
    "role heading between",
    "ok",
    jsx('<h1>a</h1><div role="heading" aria-level={2}>b</div><h3>c</h3>'),
  ],
  [
    headingOrderCheck,
    "conditional skip",
    "violation",
    jsx("<h1>a</h1>{x && <h3>b</h3>}"),
  ],

  [
    duplicateIdCheck,
    "ternary branches",
    "ok",
    jsx('{x ? <p id="a" /> : <b id="a" />}'),
  ],
  [
    duplicateIdCheck,
    "switch cases",
    "ok",
    'function A() { switch (x) { case 1: return <p id="a" />; default: return <b id="a" />; } }',
  ],
  [
    duplicateIdCheck,
    "if and else",
    "ok",
    'function A() { let n; if (x) { n = <p id="a" />; } else { n = <b id="a" />; } return n; }',
  ],
  [
    duplicateIdCheck,
    "two components",
    "warning",
    'const A = () => <p id="a" />; const B = () => <p id="a" />;',
  ],
  [
    duplicateIdCheck,
    "two conditions",
    "warning",
    jsx('{x && <p id="a" />}{!x && <p id="a" />}'),
  ],
  [
    duplicateIdCheck,
    "side by side",
    "violation",
    jsx('<p id="a" /><div><p id="a" /></div>'),
  ],

  [
    listStructureCheck,
    "item component",
    "warning",
    jsx("<ul><NavItem /><NavItem /></ul>"),
  ],
  [
    listStructureCheck,
    "div child",
    "violation",
    jsx("<ul><NavItem /><div /></ul>"),
  ],

  [
    emptyThCheck,
    "labelled checkbox",
    "ok",
    jsx('<th><input type="checkbox" aria-label="All" /></th>'),
  ],
  [
    emptyThCheck,
    "checkbox labelled elsewhere",
    "warning",
    jsx('<th><input type="checkbox" id="all" /></th>'),
  ],
  [emptyThCheck, "empty", "violation", jsx("<th><span /></th>")],

  [
    buttonNameCheck,
    "labelled icon",
    "ok",
    jsx('<button><Icon aria-label="Close" /></button>'),
  ],
  [
    buttonNameCheck,
    "labelled svg",
    "ok",
    jsx('<button><svg role="img" aria-label="Close" /></button>'),
  ],
  [
    buttonNameCheck,
    "dynamic alt",
    "ok",
    jsx("<button><img alt={x} /></button>"),
  ],
  [
    buttonNameCheck,
    "text component",
    "warning",
    jsx("<button><FormattedMessage /></button>"),
  ],
  [buttonNameCheck, "bare svg", "violation", jsx("<button><svg /></button>")],
  [
    buttonNameCheck,
    "hidden text",
    "violation",
    jsx('<button><span aria-hidden="true">×</span></button>'),
  ],
  [
    tabNameCheck,
    "text component",
    "warning",
    jsx('<div role="tab"><FormattedMessage /></div>'),
  ],
  [tabNameCheck, "empty", "violation", jsx('<div role="tab"></div>')],

  [
    newWindowOnloadCheck,
    "named click handler",
    "ok",
    "function A() { function go() { window.open(u); } return <button onClick={go}>x</button>; }",
  ],
  [
    newWindowOnloadCheck,
    "listener added on mount",
    "ok",
    "function A() { useEffect(() => { el.addEventListener('click', () => window.open(u)); }, []); return null; }",
  ],
  [
    newWindowOnloadCheck,
    "mount",
    "violation",
    "function A() { useEffect(() => { window.open(u); }, []); return null; }",
  ],
  [
    newWindowOnloadCheck,
    "timer on mount",
    "violation",
    "function A() { React.useEffect(() => { setTimeout(() => window.open(u), 5); }, []); return null; }",
  ],
  [
    newWindowOnloadCheck,
    "during render",
    "violation",
    "function A() { window.open(u); return null; }",
  ],

  [
    autocompletePurposeCheck,
    "project name",
    "warning",
    jsx('<label>Project name<input name="name" /></label>'),
  ],
  [
    autocompletePurposeCheck,
    "repository url",
    "warning",
    jsx('<input type="url" name="repo" />'),
  ],
  [
    autocompletePurposeCheck,
    "email",
    "violation",
    jsx('<input type="email" />'),
  ],

  [
    fieldsetLegendCheck,
    "legend component",
    "ok",
    jsx("<fieldset><Legend>Size</Legend></fieldset>"),
  ],
  [
    fieldsetLegendCheck,
    "unknown first child",
    "warning",
    jsx("<fieldset><Header /></fieldset>"),
  ],
  [
    fieldsetLegendCheck,
    "radios in a group component",
    "warning",
    jsx(
      '<RadioGroup><input type="radio" name="s" /><input type="radio" name="s" /></RadioGroup>',
    ),
  ],
  [
    fieldsetLegendCheck,
    "no legend",
    "violation",
    jsx("<fieldset><p>x</p></fieldset>"),
  ],

  [
    videoCaptionCheck,
    "decorative background",
    "ok",
    jsx('<video muted autoPlay loop aria-hidden="true" />'),
  ],
  [
    videoCaptionCheck,
    "muted, no controls",
    "warning",
    jsx("<video muted autoPlay loop />"),
  ],
  [
    videoCaptionCheck,
    "muted with controls",
    "violation",
    jsx("<video muted controls />"),
  ],
];

describe("source checks fail only what the code proves", () => {
  it.each(
    CASES.map(([check, name, want, code]) => ({
      id: check.id,
      check,
      name,
      want,
      code,
    })),
  )("$id: $name → $want", ({ check, code, want }) => {
    expect(verdict(check, code)).toBe(want);
  });
});
