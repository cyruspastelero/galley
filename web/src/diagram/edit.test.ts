import { expect, test } from "vitest";
import { applyEdit, type Edit } from "./edit";
import { lookOf } from "./boxes";
import { isFlow, readFlow } from "./read";
import { decode } from "./words";

function edit(text: string, ...edits: Edit[]) {
  return edits.reduce((current, next) => {
    const result = applyEdit(current, next);
    if (!result.ok) throw new Error(`${next.do} was refused: ${result.reason}\n${current}`);
    return result.text;
  }, text);
}
const refuses = (text: string, next: Edit) => expect(applyEdit(text, next)).toMatchObject({ ok: false });
function flow(text: string) {
  const read = readFlow(text);
  if (!isFlow(read)) throw new Error(`Line ${read.line} cannot be read:\n${text}`);
  return read;
}

const DOC = `---
config:
  look: classic
---
%% who gets paid
flowchart LR
  accTitle: Refunds

  ask[Refund   request] --> check{Over $500?}
  check -->|Yes| person["Person #quot;approves#quot;"]:::key & log[(Log)]
  check -- No --> paid@{ shape: doc, label: "Paid back" }
  %% the rest
  subgraph team [Support team]
    direction TB
    person -.-> told([Told]) ==> ask
  end
  classDef warm fill:#fee,stroke:#c00
  class ask,log warm;
  click ask "https://example.com" "More"
`;

test("new words change one label and nothing else", () => {
  expect(edit(DOC, { do: "words", box: "ask", words: "Ask" })).toBe(DOC.replace("ask[Refund   request]", 'ask["Ask"]'));
  expect(edit(DOC, { do: "words", box: "paid", words: "Bill" })).toBe(DOC.replace('"Paid back"', '"Bill"'));
  expect(edit("flowchart LR\n  a --> b", { do: "words", box: "b", words: "Bill" })).toBe('flowchart LR\n  a --> b["Bill"]');
  expect(edit("graph\na@{shape: doc}", { do: "words", box: "a", words: "Bill" })).toBe('graph\na@{shape: doc, label: "Bill"}');
});

test("the words that count are changed when a box is described twice", () => {
  expect(edit("flowchart LR\n a[Old] --> b\n a[New]", { do: "words", box: "a", words: "Next" })).toBe('flowchart LR\n a[Old] --> b\n a["Next"]');
});

test("whatever is typed is what the box says", () => {
  const samples = [
    'say "hi"', "a < b > c", "<script>alert(1)</script>", "C# & Go; x", "#35; #quot; &amp;", "`code`", "50%% off %%{x}%%", "a\\nb", "one\ntwo", "$$x$$",
    "sketch:lock fa:fa-user", "end", "] ) } |", "--> A", "a@{ shape: doc }", ":::key", "日本 émoji 🎉", "1. first", "- item", "**bold** _it_", "{status:green:x}", "'", "\\",
  ];
  for (const words of samples) {
    for (const [text, box] of [[DOC, "ask"], [DOC, "paid"], [DOC, "person"], [DOC, "told"]] as const) {
      expect(lookOf(flow(edit(text, { do: "words", box, words })), box)?.words && decode(lookOf(flow(edit(text, { do: "words", box, words })), box)!.words)).toBe(words);
    }
    const arrow = flow(edit(DOC, { do: "arrow-words", arrow: "L_check_paid_0", words })).model.edges.find(({ id }) => id === "L_check_paid_0");
    expect(decode(arrow!.text)).toBe(words);
    expect(decode(flow(edit(DOC, { do: "group-words", group: "team", words })).model.subgraphs[0]!.title)).toBe(words);
  }
});

test("bold words stay bold when their label is edited", () => {
  expect(edit('flowchart LR\n a["`**Pay** now`"]', { do: "words", box: "a", words: "**Pay** `later`" })).toBe('flowchart LR\n a["`**Pay** #96;later#96;`"]');
});

test("an icon stays when the words change, and words stay when the icon changes", () => {
  const text = "flowchart LR\n  a[sketch:lock Sign in] --> b";
  expect(edit(text, { do: "words", box: "a", words: "Log in" })).toBe('flowchart LR\n  a["sketch:lock Log in"] --> b');
  expect(edit(text, { do: "icon", box: "a", icon: "robot" })).toBe("flowchart LR\n  a[sketch:robot Sign in] --> b");
  expect(edit(text, { do: "icon", box: "a", icon: null })).toBe("flowchart LR\n  a[Sign in] --> b");
  expect(edit(text, { do: "icon", box: "b", icon: "robot" })).toBe("flowchart LR\n  a[sketch:lock Sign in] --> b[sketch:robot b]");
  expect(edit('graph\na@{ icon: "sketch:lock", label: "x" }', { do: "icon", box: "a", icon: "robot" })).toBe('graph\na@{ icon: "sketch:robot", label: "x" }');
});

test("every shape in the picker can be put on and taken off again", async () => {
  const { shapes } = await import("./names");
  const starts = ["a[Pay]", "a", 'a@{ shape: doc, label: "Pay" }', "a(Pay):::key", "a[sketch:phone-screen Pay]", "a[Pay]:::note"];
  for (const start of starts) {
    for (const shape of shapes) {
      const text = `flowchart LR\n  ${start} --> b\n  b --> a`;
      const shaped = edit(text, { do: "shape", box: "a", shape: shape.id });
      const look = lookOf(flow(shaped), "a")!;
      expect(look.shape?.id, shaped).toBe(shape.id);
      expect(look.words).toBe(lookOf(flow(text), "a")!.words);
      const back = lookOf(flow(edit(shaped, { do: "shape", box: "a", shape: "square" })), "a")!;
      expect(back.shape?.id).toBe("square");
      expect(back.isHighlighted).toBe(start.includes("key"));
    }
  }
  expect(edit("graph\na[Pay] --> b", { do: "shape", box: "a", shape: "diamond" })).toBe("graph\na{Pay} --> b");
  expect(edit("graph\na[Pay]", { do: "shape", box: "a", shape: "doc" }, { do: "shape", box: "a", shape: "square" })).toBe("graph\na[Pay]");
});

test("the highlight goes on and off, also where a class line sets it", () => {
  expect(edit(DOC, { do: "highlight", box: "paid", isOn: true }, { do: "highlight", box: "paid", isOn: false })).toBe(DOC);
  expect(edit(DOC, { do: "highlight", box: "person", isOn: false })).toBe(DOC.replace(":::key", ""));
  expect(edit("graph\na:::warm --> b", { do: "highlight", box: "a", isOn: true })).toBe("graph\na:::warm --> b\nclass a key");
  expect(edit("graph\na --> b\nclass a,b key", { do: "highlight", box: "a", isOn: false })).toBe("graph\na --> b\nclass b key");
  expect(edit("graph\na --> b\nclass a key\n", { do: "highlight", box: "a", isOn: false })).toBe("graph\na --> b\n");
});

test("a next step gets an arrow and lands in the same group", () => {
  const next = edit(DOC, { do: "add", after: "told" });
  expect(next).toBe(DOC.replace("==> ask\n", '==> ask\n    told --> step1["New step"]\n'));
  expect(flow(next).model.subgraphs[0]!.nodes).toContain("step1");
  expect(applyEdit(next, { do: "add", after: "step1" })).toMatchObject({ select: { kind: "box", id: "step2" } });
  expect(edit("flowchart TD", { do: "add", after: null })).toBe('flowchart TD\n  step1["New step"]');
});

test("arrows with styles by number keep them when a step is added before them", () => {
  const text = "graph\n a --> b\n c --> d\n linkStyle 1 stroke:red";
  expect(edit(text, { do: "add", after: "a" })).toBe(text + '\n a --> step1["New step"]');
  refuses(text, { do: "delete-arrow", arrow: "L_a_b_0" });
});

test("connecting two boxes does not move them between groups", () => {
  expect(edit(DOC, { do: "connect", from: "log", to: "told" })).toBe(DOC.trimEnd() + "\n  log --> told\n");
});

test("deleting a box takes its arrows, styles and links, and leaves the other boxes", () => {
  expect(edit(DOC, { do: "delete-box", box: "log" })).toBe(DOC.replace(" & log[(Log)]", "").replace("ask,log", "ask"));
  const text = edit(DOC, { do: "delete-box", box: "ask" });
  expect(text).not.toMatch(/\bask\b/);
  expect(text).toContain("  check{Over $500?}\n");
  expect(text).toContain("%% who gets paid");
  expect(edit("graph\n a --> b[B] --> c --> d", { do: "delete-box", box: "b" })).toBe("graph\n a\n c --> d");
  expect(edit("graph LR; a-->b; b-->c", { do: "delete-box", box: "c" })).toBe("graph LR; a-->b");
});

test("one arrow of a shared line can be changed on its own", () => {
  const text = "flowchart LR\n  a[A] & b --> c[C] & d --> e";
  expect(edit(text, { do: "arrow-words", arrow: "L_a_d_0", words: "Yes" })).toBe(
    'flowchart LR\n  a[A] -->|"Yes"| d\n  a --> c[C]\n  b --> c & d\n  c & d --> e',
  );
  for (const change of [{ do: "delete-arrow" }, { do: "reverse" }, { do: "dash", isDashed: true }] as const) {
    for (const { id } of flow(text).model.edges) edit(text, { ...change, arrow: id });
  }
});

test("an arrow keeps its head, length and words when its line changes", () => {
  const dash = (line: string, isDashed = true) => edit(`graph\na ${line} b`, { do: "dash", arrow: "L_a_b_0", isDashed }).slice(8, -2);
  expect(dash("-->")).toBe("-.->");
  expect(dash("---->|x|")).toBe("-...->|x|");
  expect(dash("-- x y -->")).toBe("-.->|x y|");
  expect(dash("<-->")).toBe("<-.->");
  expect(dash("o--o")).toBe("o-.-o");
  expect(dash("---")).toBe("-.-");
  expect(dash("==>")).toBe("-.->");
  expect(dash("-. x .->", false)).toBe("-->|x|");
  const words = (line: string, text: string) => edit(`graph\na ${line} b`, { do: "arrow-words", arrow: "L_a_b_0", words: text }).slice(8, -2);
  expect(words("==>", "x")).toBe('==>|"x"|');
  expect(words("-->|No|", "")).toBe("-->");
  expect(words("-. No .->", "")).toBe("-.->");
  expect(words("-->|No|", "Yes")).toBe('-->|"Yes"|');
});

test("a reversed arrow keeps its words and what its boxes say", () => {
  expect(edit("graph\n a[A] -->|x| b{B}", { do: "reverse", arrow: "L_a_b_0" })).toBe("graph\n b{B} -->|x| a[A]");
  expect(edit("graph\n a --> b --> c", { do: "reverse", arrow: "L_b_c_0" })).toBe("graph\n a --> b\n c --> b");
});

test("deleting an arrow leaves both boxes, and settings of a named arrow go with it", () => {
  expect(edit("graph\n a --> b", { do: "delete-arrow", arrow: "L_a_b_0" })).toBe("graph\n a\n b");
  expect(edit("graph\n a e1@--> b\n e1@{ animate: true }\n b --> a", { do: "delete-arrow", arrow: "e1" })).toBe("graph\n b --> a");
});

test("a group is renamed however it was named", () => {
  const rename = (line: string, id: string) => edit(`graph\n subgraph ${line}\n  a\n end`, { do: "group-words", group: id, words: "New (x)" }).split("\n")[1]!.trim();
  expect(rename("team", "team")).toBe('subgraph team["New (x)"]');
  expect(rename("team [Old]", "team")).toBe('subgraph team ["New (x)"]');
  expect(rename("Old team", "subGraph0")).toBe('subgraph "New (x)"');
  expect(edit("graph\n subgraph Old team\n  a\n end", { do: "group-words", group: "subGraph0", words: "New" })).toContain('subgraph subGraph0["New"]');
});

test("the direction and the title change their own line", () => {
  expect(edit(DOC, { do: "direction", direction: "TB" })).toBe(DOC.replace("flowchart LR", "flowchart TD"));
  expect(edit("graph\na-->b", { do: "direction", direction: "RL" })).toBe("graph RL\na-->b");
  expect(edit(DOC, { do: "title", words: 'How "refunds" work; #1' })).toBe(DOC.replace("accTitle: Refunds", 'accTitle: How "refunds" work; #1'));
  expect(edit("graph LR\n  a", { do: "title", words: "Flow" })).toBe("graph LR\n  accTitle: Flow\n  a");
  expect(edit("graph LR\n  accTitle: Flow\n  a", { do: "title", words: " " })).toBe("graph LR\n  a");
});

test("Windows line endings stay Windows line endings", () => {
  const text = DOC.replaceAll("\n", "\r\n");
  const next = edit(text, { do: "add", after: "told" }, { do: "words", box: "ask", words: "a\nb" }, { do: "delete-arrow", arrow: "L_check_log_0" });
  expect(next.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
});

test("a text with a mistake is not touched, and says which line", () => {
  expect(applyEdit("flowchart LR\n a[x --> b", { do: "direction", direction: "TB" })).toMatchObject({ ok: false, reason: expect.stringContaining("Line 2") });
});

test("a comment inside a chain is never lost", () => {
  for (const text of ["graph\n a & b\n%% why\n --> c", "graph\n a\n%% why\n --> b --> c"]) {
    for (const { id } of flow(text).model.edges) {
      for (const change of [{ do: "delete-arrow" }, { do: "reverse" }, { do: "dash", isDashed: true }, { do: "arrow-words", words: "x" }] as const) {
        const result = applyEdit(text, { ...change, arrow: id });
        if (result.ok) expect(result.text).toMatch(/\n%% why\n/);
      }
    }
  }
});
