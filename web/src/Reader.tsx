import { Component, createRef, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LiveEdit } from "../../src/core/live";
import type { Block, Doc } from "../../src/core/types";
import { addEditButtons, useDiagramEditor } from "./EditDiagram";
import { diagram } from "./images";
import { liveBlocks, LiveMarker } from "./LiveMarker";
import type { Proof } from "./proof";
export { revealLiveLine } from "./LiveMarker";

/** `isFixed` is for a text that cannot be edited where it is shown. */
export const Content = memo(function Content({ html, doc, isFixed }: { html: string; doc: string; isFixed?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelectorAll("pre, code, kbd").forEach((node) => node.setAttribute("translate", "no"));
    if (ref.current && !isFixed) addEditButtons(ref.current);
    let active = true;
    ref.current?.querySelectorAll<HTMLElement>(".diagram pre").forEach(async (source) => {
      try {
        const image = new Image();
        image.alt = source.textContent ?? "Diagram";
        image.src = await diagram(image.alt, doc);
        await image.decode();
        if (active) source.replaceWith(image);
      } catch {
        if (active) source.before("Could not draw this diagram. Check the Mermaid source.");
      }
    });
    return () => {
      active = false;
    };
  }, [html, doc]);
  return <div ref={ref} dangerouslySetInnerHTML={{ __html: html }} />;
});

interface ReaderProps {
  doc: Doc;
  live?: readonly LiveEdit[];
  marks: number[];
  step?: { index: number };
  jump: (line: number) => void;
}

interface Anchor {
  element: Element;
  offset: number;
  reader: HTMLElement;
}

// Measure before React moves the keyed nodes. Safari has no native scroll anchoring.
class Page extends Component<ReaderProps, object, Anchor | null> {
  private article = createRef<HTMLElement>();

  getSnapshotBeforeUpdate(previous: ReaderProps) {
    const article = this.article.current;
    const reader = article?.closest<HTMLElement>(".reader");
    if (!article || !reader?.scrollTop || previous.doc.hash === this.props.doc.hash) return null;
    const top = reader.getBoundingClientRect().top;
    const retained = new Set(this.props.doc.blocks.map((block) => block.key));
    for (const element of article.children) {
      const block = previous.doc.blocks[Number(element.getAttribute("data-block"))];
      if (!block || !retained.has(block.key)) continue;
      const rect = element.getBoundingClientRect();
      if (rect.bottom > top) return { element, offset: rect.top - top, reader };
    }
    return null;
  }

  componentDidUpdate(_: ReaderProps, __: object, anchor?: Anchor | null) {
    if (!anchor?.element.isConnected) return;
    const { element, offset, reader } = anchor;
    reader.scrollTop += element.getBoundingClientRect().top - reader.getBoundingClientRect().top - offset;
  }

  render() {
    return (
      <article ref={this.article}>
        <Blocks {...this.props} />
      </article>
    );
  }
}

function Blocks({ doc, live, marks, step, jump }: ReaderProps) {
  const editing = useMemo(() => liveBlocks(doc, live), [doc, live]);
  const counts = new Map<string, number>();
  function row(block: Block, index: number) {
    const count = counts.get(block.key) ?? 0;
    counts.set(block.key, count + 1);
    const mark = marks.indexOf(index);
    const current = step && marks[step.index] === index;
    const positions = editing.get(index);
    return (
      <section
        key={block.key + ":" + count}
        className="block"
        data-block={index}
        data-current={current || undefined}
        data-live={positions ? true : undefined}
      >
        <button
          className={"gutter" + (mark >= 0 ? " marked" : "")}
          onClick={() => jump(block.line)}
          aria-label={`${mark >= 0 ? "Change " + (mark + 1) + ". " : ""}Edit line ${block.line}`}
          title={"Edit line " + block.line}
        >
          <span>{mark >= 0 ? mark + 1 : block.line}</span>
        </button>
        <Content html={block.html} doc={doc.path} />
        {positions && <LiveMarker positions={positions} />}
      </section>
    );
  }
  return (
    <>
      {doc.blocks.map(row)}
      {!doc.blocks.length && <button onClick={() => jump(1)}>Start writing</button>}
    </>
  );
}

function jumpTo(container: HTMLElement | null, slug: string) {
  const heading = container?.querySelector<HTMLElement>("#" + CSS.escape(slug));
  if (!heading) return;
  heading.tabIndex = -1;
  heading.scrollIntoView({ block: "start" });
  heading.focus({ preventScroll: true });
}

function useActiveHeading(doc: Doc, ref: React.RefObject<HTMLDivElement | null>) {
  const [active, setActive] = useState("");
  useLayoutEffect(() => {
    const reader = ref.current!;
    const items = Array.from(reader.querySelectorAll<HTMLElement>("article :is(h1,h2,h3,h4,h5,h6)[id]"));
    const track = () => {
      const bounds = reader.getBoundingClientRect();
      const readingLine = bounds.top + bounds.height / 3;
      const bottom =
        reader.clientHeight > 0 &&
        reader.scrollHeight > reader.clientHeight &&
        reader.scrollTop + reader.clientHeight >= reader.scrollHeight - 1;
      const current = bottom
        ? items.at(-1)
        : items.findLast((item) => item.getBoundingClientRect().top <= readingLine);
      setActive(current?.id ?? "");
    };
    track();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(track) : undefined;
    observer?.observe(reader);
    observer?.observe(reader.querySelector("article")!);
    reader.addEventListener("scroll", track, { passive: true });
    return () => {
      observer?.disconnect();
      reader.removeEventListener("scroll", track);
    };
  }, [doc]);
  return active;
}

export function Reader({ proof, proofNow, ...props }: ReaderProps & { proof: Proof; proofNow: () => Proof }) {
  const { doc, step } = props;
  const diagramEditor = useDiagramEditor(doc, proof, proofNow);
  const ref = useRef<HTMLDivElement>(null);
  const active = useActiveHeading(doc, ref);
  const headings = doc.headings.filter((h) => h.level !== 1 || doc.headings[0] !== h);
  const current = headings.some((item) => item.slug === active) ? active : headings[0]?.slug;
  useLayoutEffect(() => {
    if (step) ref.current?.querySelector("[data-current]")?.scrollIntoView({ block: "center" });
  }, [step]);
  return (
    <div
      className="reader"
      ref={ref}
      data-path={doc.path}
      data-hash={doc.hash}
      tabIndex={0}
      aria-label="Document"
      onClick={(event) => {
        diagramEditor.open(event.target as Element);
        const anchor = (event.target as Element).closest<HTMLAnchorElement>("a[data-anchor]");
        if (anchor) {
          event.preventDefault();
          jumpTo(ref.current, decodeURIComponent(anchor.hash.slice(1)));
        }
      }}
    >
      <div className="sheet">
        <Page {...props} />
        {!!headings.length && (
          <nav className="outline" aria-label="On this page">
            <strong>On this page</strong>
            {headings.map((h) => (
              <button
                key={h.slug}
                style={{ paddingLeft: 12 + Math.max(0, h.level - 2) * 12 }}
                aria-current={current === h.slug ? "location" : undefined}
                onClick={() => jumpTo(ref.current, h.slug)}
              >
                {h.text}
              </button>
            ))}
          </nav>
        )}
      </div>
      {diagramEditor.dialog}
    </div>
  );
}
