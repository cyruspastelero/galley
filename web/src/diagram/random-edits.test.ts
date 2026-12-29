import { expect, test } from "vitest";
import { applyEdit, type Edit } from "./edit";
import { icons, shapes } from "./names";
import { boxesOf, isFlow, readFlow, type Flow } from "./read";

/** The same numbers every run, so a failure can be repeated. */
function dice(seed: number) {
  let state = seed;
  const next = () => {
    state = (Math.imul(state ^ (state >>> 15), 1 | state) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (odds: number) => next() < odds, pick: <T,>(items: readonly T[]) => items[Math.floor(next() * items.length)]! };
}
type Dice = ReturnType<typeof dice>;

const NAMES = ["a", "b", "c1", "pay-out", "Log_in", "x.y", "über"];
const LABELS = ["[Pay out]", '["Say #quot;yes#quot; (now)"]', "{Over $500?}", "([Start])", "[(Data)]", "((o))", '["`**bold** _it_`"]', "[one<br/>two]", "[sketch:lock Sign in]", "(Round)", "[[Sub]]", "{{Hex}}", "[/In/]", ">Odd]"];
const DATA = ['@{ shape: doc, label: "Bill, final" }', "@{shape: cloud}", '@{\n    shape: cyl\n    label: "Rows"\n  }'];
const LINKS = [" --> ", "-->", " -->|Yes| ", ' -->|"a | b"| ', " -- some words --> ", " -.-> ", " -. maybe .-> ", " ==> ", " --- ", " <--> ", " o--o ", " ---> "];
const TYPED = ["Ask", 'say "hi" [x]', "a < b & c; #1", "line\nbreak", "%% no", "日本", "--> x", ""];

function randomFlow({ chance, pick }: Dice) {
  const mention = () => {
    const name = pick(NAMES);
    if (chance(0.15)) return name + pick(DATA);
    return name + (chance(0.4) ? pick(LABELS) : "") + (chance(0.15) ? pick([":::key", ":::warm"]) : "");
  };
  const group = () => mention() + (chance(0.2) ? " & " + mention() : "");
  const chain = () => {
    let line = group();
    while (chance(0.6)) line += pick(LINKS) + group();
    return line;
  };
  const lines: string[] = [];
  const add = (indent: string, amount: number) => {
    for (let count = 0; count < amount; count += 1) {
      if (chance(0.12)) lines.push(`${indent}%% ${pick(["why", "a --> b", "todo; later"])} ${count}`);
      if (chance(0.1)) lines.push(pick(["", "  "]));
      lines.push(indent + chain() + (chance(0.1) ? ";" : "") + (chance(0.08) ? " " : ""));
    }
  };
  add("  ", pick([1, 2, 3]));
  if (chance(0.5)) {
    lines.push(`  subgraph ${pick(["team", "team [Support team]", 'team ["Us & them"]', "Two words"])}`);
    if (chance(0.3)) lines.push("    direction TB");
    add("    ", pick([1, 2]));
    lines.push("  end");
  }
  add("  ", pick([0, 1, 2]));
  if (chance(0.3)) lines.push("  classDef warm fill:#fee,stroke:#c00");
  if (chance(0.3)) lines.push(`  class ${pick(NAMES)},${pick(NAMES)} ${pick(["key", "warm"])}`);
  if (chance(0.2)) lines.push(`  style ${pick(NAMES)} fill:#eef`);
  if (chance(0.15)) lines.push("  linkStyle 0 stroke:red");
  const head = pick(["", "%%{init: {'flowchart': {'curve': 'basis'}}}%%\n", "---\ntitle: Money\n---\n"]);
  return (head + pick(["flowchart LR", "graph TD", "graph", "flowchart BT"]) + "\n" + lines.join("\n") + (chance(0.5) ? "\n" : "")).replaceAll("\n", chance(0.2) ? "\r\n" : "\n");
}

function randomEdit({ chance, pick }: Dice, flow: Flow): Edit {
  const box = pick(boxesOf(flow)).id;
  const words = pick(TYPED);
  const edits: Edit[] = [
    { do: "words", box, words },
    { do: "shape", box, shape: pick(shapes).id },
    { do: "icon", box, icon: chance(0.3) ? null : pick(icons).name },
    { do: "highlight", box, isOn: chance(0.5) },
    { do: "add", after: chance(0.8) ? box : null },
    { do: "connect", from: box, to: pick(boxesOf(flow)).id },
    { do: "delete-box", box },
    { do: "direction", direction: pick(["TB", "LR", "BT", "RL"]) },
    { do: "title", words },
  ];
  const arrow = flow.model.edges.length ? pick(flow.model.edges).id : null;
  if (arrow) edits.push({ do: "arrow-words", arrow, words }, { do: "dash", arrow, isDashed: chance(0.5) }, { do: "reverse", arrow }, { do: "delete-arrow", arrow });
  if (flow.model.subgraphs[0]) edits.push({ do: "group-words", group: flow.model.subgraphs[0].id, words: words || "Team" });
  return pick(edits);
}

/** What an edit may touch: the names on its lines. Every other line has to stay as it is. */
function touched(edit: Edit, flow: Flow): string[] {
  if ("box" in edit) {
    const named = flow.model.edges.filter(({ start, end }) => edit.do === "delete-box" && (start === edit.box || end === edit.box));
    return [edit.box, ...named.flatMap(({ start, end }) => [start, end])];
  }
  if ("arrow" in edit) {
    const { start, end } = flow.model.edges.find(({ id }) => id === edit.arrow)!;
    return [start, end];
  }
  return [];
}

const isWithin = (line: string, names: string[]) => names.some((name) => line.includes(name));

function expectOthersUnchanged(before: string, after: string, edit: Edit, flow: Flow) {
  const names = touched(edit, flow);
  const own = (line: string) =>
    (edit.do === "direction" && /^(flowchart|graph)/.test(line)) || (edit.do === "group-words" && /subgraph/.test(line)) || (edit.do === "title" && /accTitle/.test(line));
  // Lines of a `@{ … }` block belong to the box above them.
  const kept = before.split(/(?<=\n)/).filter((line) => !own(line) && !isWithin(line, names) && !/^\s*(shape:|label:|\})/.test(line));
  const left = after.split(/(?<=\n)/);
  let at = 0;
  for (const line of kept) {
    const found = left.findIndex((other, index) => index >= at && (other === line || other.trimEnd() === line.trimEnd()));
    expect(found, `${JSON.stringify(edit)} lost ${JSON.stringify(line)}\n${before}\n=>\n${after}`).toBeGreaterThanOrEqual(0);
    at = found + 1;
  }
}

const wordsOf = (flow: Flow, except: string) => Object.fromEntries(boxesOf(flow).filter(({ id }) => id !== except).map(({ id, text, type, styles }) => [id, [text, type ?? "square", styles]]));

test("any edit leaves everything it was not about as it was", () => {
  let edits = 0;
  let refusals = 0;
  let diagrams = 0;
  for (let seed = 1; seed <= 1500; seed += 1) {
    const random = dice(seed * 7919);
    let text = randomFlow(random);
    for (let count = 0; count < 5; count += 1) {
      const flow = readFlow(text);
      if (!isFlow(flow)) {
        expect(count, `an edit broke the text\n${text}`).toBe(0);
        break;
      }
      if (!count) diagrams += 1;
      if (!boxesOf(flow).length) break;
      const edit = randomEdit(random, flow);
      const result = applyEdit(text, edit);
      edits += 1;
      if (!result.ok) {
        refusals += 1;
        if (process.env['SHOW']) console.log(JSON.stringify(edit), '\n' + text);
        continue;
      }
      expectOthersUnchanged(text, result.text, edit, flow);
      const after = readFlow(result.text) as Flow;
      const about = "box" in edit ? edit.box : "";
      expect(wordsOf(after, edit.do === "add" ? (result.select?.id ?? "") : about), `${JSON.stringify(edit)}\n${text}\n=>\n${result.text}`).toEqual(wordsOf(flow, about));
      text = result.text;
    }
  }
  expect(diagrams).toBeGreaterThan(900);
  // Refusing everything would pass the checks above.
  expect(refusals / edits).toBeLessThan(0.05);
}, 60_000);
