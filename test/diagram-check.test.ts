import { describe, expect, it } from "vitest";
import { checkDiagram } from "../src/sketch/lint.js";
import { examples } from "../src/sketch/examples.js";

const check = async (code: string) => (await checkDiagram(code)).findings;
const only = async (code: string) => {
  const findings = await check(code);
  expect(findings).toHaveLength(1);
  return findings[0]!;
};

describe("mistakes in a diagram say how to fix them", () => {
  it.each([
    ["brackets in a label", "flowchart LR\n  A[Pay (now)] --> B", 'A["Pay (now)"] --> B'],
    ["square brackets in a label", "flowchart LR\n  A[items[0]] --> B[Next]", 'A["items[0]"] --> B[Next]'],
    ["brackets in the second box", "flowchart LR\n  A[Start] --> B[Pay (now)]", 'A[Start] --> B["Pay (now)"]'],
    ["brackets in a decision", "flowchart LR\n  A{Is it (ok)?} -->|yes| B", 'A{"Is it (ok)?"} -->|yes| B'],
    ["brackets on an arrow", "flowchart LR\n  A -->|Yes (now)| B", 'A -->|"Yes (now)"| B'],
    ["quotes in a label", 'flowchart LR\n  A[Say "hi"] --> B', 'A["Say #quot;hi#quot;"] --> B'],
    ["a box called end", "flowchart LR\n  A --> end", "A --> finish[End]"],
    ["a box called end with a label", "flowchart LR\n  A --> end[Done]", "A --> finish[Done]"],
    ["a short arrow", "flowchart LR\n  A -> B", "A --> B"],
    ["a double arrow", "flowchart LR\n  A => B", "A --> B"],
    ["a typed arrow", "flowchart LR\n  A → B", "A --> B"],
  ])("%s", async (_name, code, fixed) => {
    expect(await only(code)).toMatchObject({ level: "error", line: 2, source: code.split("\n")[1]!.trim(), fix: `Write: ${fixed}` });
  });

  it("asks for the kind of diagram when the first line leaves it out", async () => {
    expect(await only("A --> B")).toMatchObject({ level: "error", line: 1, fix: expect.stringContaining("flowchart LR") });
    expect(await only("A->>B: Hi")).toMatchObject({ fix: expect.stringContaining("probably: sequenceDiagram") });
  });

  it("counts lines from the top of the diagram, front matter included", async () => {
    expect(await only("---\ntitle: Pay\n---\nflowchart LR\nA -> B")).toMatchObject({ line: 5 });
  });

  it("a state's name with a space", async () => {
    expect((await check("stateDiagram-v2\nIn review --> Done"))[0]).toMatchObject({ level: "error", line: 2, fix: expect.stringContaining("InReview") });
  });
});

describe("diagrams that are hard to read get advice", () => {
  it("more than 12 boxes", async () => {
    const chain = Array.from({ length: 13 }, (_, index) => `s${index}`).join(" --> ");
    expect(await only(`flowchart TD\n${chain}`)).toMatchObject({ level: "warning", message: expect.stringContaining("13 boxes") });
  });

  it("a label that is a sentence", async () => {
    expect(await only("flowchart LR\nA --> B[The customer gets an email with the receipt]")).toMatchObject({ level: "warning", line: 2 });
  });

  it("a long row from left to right", async () => {
    expect(await only("flowchart LR\na[Order placed] --> b[Stock checked] --> c[Items reserved] --> d[Payment taken] --> e[Box packed] --> f[Courier called] --> g[Order sent] --> h[Order closed]")).toMatchObject({ fix: expect.stringContaining("TD") });
  });

  it("a decision whose exits do not say when they are taken", async () => {
    expect(await only("flowchart LR\nA{Paid?} -->|Yes| B\nA --> C")).toMatchObject({ level: "warning", line: 3, fix: "Label each one: A -->|Yes| C" });
  });

  it("an icon that does not exist, with the closest names", async () => {
    const { drawing, findings } = await checkDiagram("flowchart LR\nA[sketch:serverr API] --> B");
    expect(findings).toMatchObject([{ level: "warning", line: 2, fix: expect.stringContaining("sketch:server") }]);
    expect(drawing!.svg).toContain("API");
  });

  it("an icon from another set", async () => {
    expect(await only("flowchart LR\nA[fa:fa-server API] --> B")).toMatchObject({ fix: expect.stringContaining("sketch:server") });
  });

  it("a style name that nothing defines", async () => {
    expect(await only("flowchart LR\nA:::highlight --> B")).toMatchObject({ fix: expect.stringContaining(":::key") });
  });
});

it.each(examples)("the $kind example draws without a single remark", async ({ code }) => {
  const { drawing, findings } = await checkDiagram(code);
  expect(findings).toEqual([]);
  expect(drawing!.isSketch).toBe(true);
});
