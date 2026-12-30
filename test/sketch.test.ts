import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { SHAPES, catalogue, iconGroups, iconItems, wholeDiagram } from "../src/sketch/catalogue.js";
import { drawDiagram, type SyntaxNode } from "../src/sketch/engine.js";
import { examples } from "../src/sketch/examples.js";
import { fineliner } from "../src/sketch/fineliner.js";
import { builtInIcons } from "../src/sketch/icons.js";
import { checkDiagram } from "../src/sketch/lint.js";
import { MARKER } from "../src/sketch/pen.js";

const draw = async (code: string) => (await drawDiagram(code)).svg;
const open = (svg: string) => new JSDOM(svg, { contentType: "image/svg+xml" }).window.document;
const count = (text: string, part: string) => text.split(part).length - 1;
const classic = "---\nconfig:\n  look: classic\n---\n";

describe("the drawing", () => {
  it.each(["pie", "flowchart-v2"])("lets no colour of a %s carry markup into the page", (kind) => {
    const hostile = "red&quot; onload=&quot;alert(1)&quot;/>&lt;script>alert(1)&lt;/script>&lt;path d=&quot;";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" class="mermaid-${kind}"><g class="node" fill="${hostile}" stroke="${hostile}"><path d="M0 0L50 0L50 50Z" fill="${hostile}" stroke="${hostile}"/><rect x="0" y="0" width="40" height="20" fill="${hostile}" stroke="${hostile}"/><circle cx="20" cy="20" r="9" fill="${hostile}" stroke="${hostile}"/><line x1="0" y1="0" x2="9" y2="9" stroke="${hostile}"/><text x="1" y="9" fill="${hostile}">Hi</text></g></svg>`;
    const drawn = fineliner(svg, builtInIcons);
    const page = new JSDOM(drawn).window.document;
    expect(page.querySelector("svg")).not.toBeNull();
    expect(page.querySelector("script")).toBeNull();
    expect([...page.querySelectorAll("*")].filter((element) => element.hasAttribute("onload"))).toEqual([]);
  });

  it("is the same every time for the same text", async () => {
    for (const { code } of examples) expect(await draw(code)).toBe(await draw(code));
  });

  it("carries its own lettering and asks the network for nothing", async () => {
    const svg = await draw("flowchart LR\nA[Hello] --> B");
    expect(svg).toContain('@font-face{font-family:"Patrick Hand"');
    expect(svg.replaceAll("http://www.w3.org/2000/svg", "")).not.toMatch(/https?:/);
  });

  it("keeps a group's title readable when an arrow runs through it", async () => {
    const page = open(await draw("flowchart TD\nX --> A\nsubgraph G [Refund service]\nA --> B\nend"));
    const title = [...page.querySelectorAll("text")].find((text) => text.textContent === "Refund service")!;
    const arrows = page.querySelector(".edge")!;
    expect(arrows.compareDocumentPosition(title) & 4).toBe(4);
    expect(title.previousElementSibling!.getAttribute("fill")).toBe("#ffffff");
  });

  it("wraps a label beside an icon no sooner than without one", async () => {
    const lines = async (label: string) => [...open(await draw(`flowchart LR\nA[${label}]`)).querySelectorAll('[data-id="A"] text, [data-id="A"] tspan[y]')].map((line) => line.textContent).filter(Boolean);
    expect(await lines("sketch:package Shop packs order")).toEqual(["Shop packs", "order"]);
  });

  it("draws an arrow that starts at a group", async () => {
    const page = open(await draw("flowchart LR\nsubgraph clients [Clients]\nA\nB\nend\nclients -->|Asks| C"));
    expect(page.querySelectorAll('.edge[data-ast="e:clients>C"] path').length).toBeGreaterThan(1);
  });

  it("highlights only what asks for it", async () => {
    expect(await draw("flowchart LR\nA --> B")).not.toContain(MARKER);
    const marked = open(await draw("flowchart LR\nA:::key --> B"));
    expect(marked.querySelector('[data-id="A"]')!.innerHTML).toContain(MARKER);
    expect(marked.querySelector('[data-id="B"]')!.innerHTML).not.toContain(MARKER);
  });

  it("keeps the look Mermaid gives it when it asks for the classic one", async () => {
    const { svg, isSketch } = await drawDiagram(`${classic}flowchart LR\nA[Hello] --> B`);
    expect(isSketch).toBe(false);
    expect(svg).not.toContain("Patrick Hand");
    expect(svg).toContain("Hello");
  });

  it("leaves icons out of the classic look instead of printing their names", async () => {
    const svg = await draw(`${classic}flowchart LR\nA[sketch:lock Sign in] --> B[sketch:phone-screen Orders]`);
    expect(svg).not.toContain("sketch:");
    expect(svg).toContain("Sign in");
  });

  it.each([
    ["pie", 'pie\n  "Late" : 3\n  "Lost" : 1', "Late"],
    ["gantt", "gantt\n  dateFormat YYYY-MM-DD\n  section Build\n  Design :a1, 2026-01-05, 5d", "Design"],
    ["timeline", "timeline\n  2024 : Founded", "Founded"],
    ["mindmap", "mindmap\n  root((Refunds))\n    Policy", "Policy"],
    ["class", "classDiagram\n  class Order\n  Order : +total()", "total"],
    ["git", 'gitGraph\n  commit id: "one"', "one"],
    ["quadrant", "quadrantChart\n  Search: [0.3, 0.8]", "Search"],
  ])("draws a %s diagram in our lettering", async (_kind, code, word) => {
    const svg = await draw(code);
    expect(svg).toContain("Patrick Hand");
    expect(open(svg).documentElement.textContent).toContain(word);
  });
});

describe("the app can tell what a reader clicks", () => {
  const code = "flowchart LR\nsubgraph G [Group]\nA[sketch:lock Start] -->|yes| B{Ok?}\nend\nA --> B\nB --> C[sketch:phone-screen Done]";
  it.each([["sketch", code], ["classic", classic + code]])("boxes, arrows and groups keep their names in the %s look", async (_look, text) => {
    const page = open(await draw(text));
    for (const id of ["A", "B", "C"]) {
      const node = page.querySelector(`.node[data-id="${id}"][data-ast="n:${id}"]`)!;
      expect(node.querySelectorAll("path, rect, polygon, text").length).toBeGreaterThan(0);
    }
    expect(page.querySelector('.node[data-id="A"]')!.textContent).toContain("Start");
    expect([...page.querySelectorAll(".edge")].map((edge) => edge.getAttribute("data-ast"))).toEqual(["e:A>B", "e:A>B#2", "e:B>C"]);
    for (const edge of page.querySelectorAll(".edge")) expect(edge.querySelectorAll("path").length).toBeGreaterThan(1);
    expect([...page.querySelectorAll('[data-id="G"]')].map((part) => part.textContent).join("")).toBe("Group");
  });

  it("lanes keep their names too", async () => {
    const page = open(await draw("swimlane LR\nsubgraph One\nA\nend\nsubgraph Two\nB\nend\nA --> B"));
    expect(page.querySelector('.cluster[data-id="Two"]')!.textContent).toContain("Two");
  });
});

describe("a hostile diagram", () => {
  it.each([["sketch", ""], ["classic", classic]])("loads and runs nothing in the %s look", async (_look, front) => {
    const code = `${front}flowchart LR
A["<img src=https://evil.example/a.png onerror=alert(1)><script>alert(1)</script>"] --> B
click A href "https://evil.example/click"
C@{ img: "https://evil.example/b.png", label: "Picture", w: 60, h: 60 }`;
    const page = open(await draw(code));
    expect(page.querySelectorAll("a, image, script, foreignObject, use, iframe")).toHaveLength(0);
    for (const element of page.querySelectorAll("*")) {
      for (const { name, value } of element.attributes) {
        expect(name).not.toMatch(/^on|href|src/i);
        if (!name.startsWith("xmlns")) expect(value).not.toMatch(/https?:|javascript:/i);
      }
    }
  });

  it("cannot change the look through its own settings", async () => {
    const svg = await draw('%%{init: {"securityLevel": "loose", "themeCSS": "@import url(https://evil.example/a.css)", "fontFamily": "Evil"}}%%\nflowchart LR\nA');
    expect(svg).not.toMatch(/evil/i);
  });
});

describe("the list of shapes, lines and icons", () => {
  const items = catalogue().flatMap(({ title, items }) => items.map((item) => ({ ...item, title })));

  it.each(items)("$title: $name draws", async (item) => {
    const { drawing, findings } = await checkDiagram(wholeDiagram(item).replace("\n", "\naccTitle: Sample\n"));
    expect(findings).toEqual([]);
    expect(open(drawing!.svg).querySelectorAll("path").length).toBeGreaterThan(0);
    expect(drawing!.svg).not.toContain("sketch:");
    expect(item.use).not.toBe("");
  });

  it.each(SHAPES.filter(({ brackets }) => brackets))("$name goes by the name Mermaid gives it", async ({ code, shape }) => {
    const { tree } = await drawDiagram(`flowchart LR\n${code}`);
    const nodes = (node: SyntaxNode): SyntaxNode[] => [node, ...(node.children ?? []).flatMap(nodes)];
    expect(nodes(tree!).find(({ type }) => type === "Node")!["shape"]).toBe(shape);
  });

  it("puts every icon in a group, in the order of index.json", () => {
    const index = JSON.parse(readFileSync("assets/sketch/icons/index.json", "utf8")) as Record<string, { group: string }>;
    expect(Object.entries(builtInIcons).map(([name, { group }]) => [name, group])).toEqual(Object.entries(index).map(([name, { group }]) => [name, group]));
    const groups = iconGroups(iconItems());
    expect(groups.map(({ title }) => title)).toContain("Google Cloud");
    expect(groups.flatMap(({ items }) => items)).toHaveLength(Object.keys(index).length);
    expect(new Set(groups.map(({ title }) => title)).size).toBe(groups.length);
  });

  it("finds an icon by the word a developer would type", () => {
    for (const [word, name] of [["k8s", "gcp-gke"], ["bucket", "gcp-cloud-storage"], ["jwt", "token"], ["nginx", "load-balancer"], ["cron", "scheduler"]] as const) {
      expect(iconItems().filter(({ also }) => also.includes(word)).map((item) => item.name)).toContain(name);
    }
  });

  it("holds every icon in the folder", () => {
    const files = readdirSync("assets/sketch/icons").filter((file) => file.endsWith(".svg")).map((file) => file.slice(0, -4));
    expect(Object.keys(builtInIcons).sort()).toEqual(files.sort());
    expect(Object.keys(JSON.parse(readFileSync("assets/sketch/icons/index.json", "utf8"))).sort()).toEqual(files);
  });
});
