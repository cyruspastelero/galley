import { useEffect, useId, useState } from "react";
import {
  AppWindow, ArrowLeftRight, ArrowRight, Circle, Cloud, Cylinder, Diamond, FileText, Hexagon, Pill, Plus, RectangleHorizontal, Shapes, Smartphone, SquareSplitHorizontal, StickyNote, Trash2,
  type LucideIcon,
} from "lucide-react";
import { lookOf } from "./boxes";
import type { Direction, Edit } from "./edit";
import { Icon, IconPicker, useIcons } from "./IconPicker";
import { shapes } from "./names";
import { nameOf } from "./naming";
import type { Flow } from "./read";
import { decode, splitLabel } from "./words";

export interface PanelProps {
  flow: Flow;
  apply: (edit: Edit, key?: string) => void;
}

const SHAPE_ICONS: Record<string, LucideIcon> = {
  square: RectangleHorizontal,
  stadium: Pill,
  diamond: Diamond,
  cylinder: Cylinder,
  subroutine: SquareSplitHorizontal,
  circle: Circle,
  hexagon: Hexagon,
  doc: FileText,
  cloud: Cloud,
  note: StickyNote,
  "phone-screen": Smartphone,
  "browser-screen": AppWindow,
};

interface WordsProps {
  label: string;
  /** Null when the label holds formatting. */
  words: string | null;
  change: (words: string) => void;
  hint?: string;
  isOneLine?: boolean;
}

/** Changes the drawing with every letter. Keeps what was typed even if the diagram cannot take it. */
export function Words({ label, words, change, hint, isOneLine }: WordsProps) {
  const [typed, setTyped] = useState(words ?? "");
  const hintId = useId();
  // A space at the end is not in the diagram yet, but more words may follow it.
  useEffect(() => setTyped((now) => (now.trim() === words?.trim() ? now : (words ?? ""))), [words]);
  if (words === null) return <p>These words have formatting that only the text can change.</p>;
  const field = {
    value: typed,
    "aria-describedby": hint ? hintId : undefined,
    onChange: (event: { target: { value: string } }) => {
      setTyped(event.target.value);
      change(event.target.value);
    },
  };
  return (
    <label className="field">
      {label}
      {isOneLine ? <input {...field} /> : <textarea rows={2} {...field} />}
      {hint && <small id={hintId}>{hint}</small>}
    </label>
  );
}

interface BoxPanelProps extends PanelProps {
  box: string;
  /** The doc's. Its folder may have icons of its own. */
  path: string;
  connect: () => void;
}

export function BoxPanel({ flow, apply, box, path, connect }: BoxPanelProps) {
  const [isPicking, setPicking] = useState(false);
  const icons = useIcons(path);
  const look = lookOf(flow, box);
  if (!look) return null;
  return (
    <>
      <Words
        label="Words"
        words={decode(look.words, look.isMarkdown)}
        hint={look.isMarkdown ? "**Two stars** make words bold, *one* makes them italic." : undefined}
        change={(words) => apply({ do: "words", box, words }, "words " + box)}
      />
      <div className="buttons">
        <button className="secondary" onClick={() => apply({ do: "add", after: box })}>
          <Plus />
          Add next step
        </button>
        <button className="secondary" onClick={connect}>
          <ArrowRight />
          Connect to…
        </button>
      </div>
      <fieldset>
        <legend>Shape</legend>
        <div className="shapes">
          {shapes.map(({ id, name, use }) => {
            const Outline = SHAPE_ICONS[id] ?? Shapes;
            return (
              <button key={id} title={use} aria-pressed={look.shape?.id === id} onClick={() => apply({ do: "shape", box, shape: id })}>
                <Outline />
                {name}
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="buttons">
        {!look.shape?.screen && (
          <button className="secondary" aria-expanded={isPicking} onClick={() => setPicking(!isPicking)}>
            {look.icon ? <Icon name={look.icon} icons={icons} /> : <Shapes />}
            {look.icon ? "Icon: " + look.icon.replace(/^.*:/, "") : "Add icon"}
          </button>
        )}
        <button className="secondary" aria-pressed={look.isHighlighted} onClick={() => apply({ do: "highlight", box, isOn: !look.isHighlighted })}>
          <span className="swatch" />
          Highlight
        </button>
      </div>
      {isPicking && !look.shape?.screen && <IconPicker icons={icons} current={look.icon} pick={(icon) => apply({ do: "icon", box, icon })} />}
      <button className="remove" onClick={() => apply({ do: "delete-box", box })}>
        <Trash2 />
        Delete box
      </button>
    </>
  );
}

export function ArrowPanel({ flow, apply, arrow }: PanelProps & { arrow: string }) {
  const edge = flow.model.edges.find(({ id }) => id === arrow);
  if (!edge) return null;
  const isDashed = edge.stroke === "dotted";
  return (
    <>
      <p>
        From <strong>{nameOf(flow, edge.start)}</strong> to <strong>{nameOf(flow, edge.end)}</strong>
      </p>
      <Words label="Words on the arrow" words={decode(splitLabel(edge.text).words, edge.labelType === "markdown")} change={(words) => apply({ do: "arrow-words", arrow, words }, "words " + arrow)} />
      <fieldset>
        <legend>Line</legend>
        <div className="choices">
          <button aria-pressed={!isDashed} onClick={() => isDashed && apply({ do: "dash", arrow, isDashed: false })}>
            Solid
          </button>
          <button aria-pressed={isDashed} onClick={() => !isDashed && apply({ do: "dash", arrow, isDashed: true })}>
            Dashed
          </button>
        </div>
      </fieldset>
      <div className="buttons">
        <button className="secondary" onClick={() => apply({ do: "reverse", arrow })}>
          <ArrowLeftRight />
          Turn around
        </button>
        <button className="remove" onClick={() => apply({ do: "delete-arrow", arrow })}>
          <Trash2 />
          Delete arrow
        </button>
      </div>
    </>
  );
}

export function GroupPanel({ flow, apply, group }: PanelProps & { group: string }) {
  const found = flow.model.subgraphs.find(({ id }) => id === group);
  if (!found) return null;
  return <Words label="Group name" words={decode(found.title, found.labelType === "markdown")} change={(words) => words.trim() && apply({ do: "group-words", group, words }, "words " + group)} />;
}

const DIRECTIONS: [Direction, string][] = [["LR", "Left to right"], ["TB", "Top to bottom"], ["RL", "Right to left"], ["BT", "Bottom to top"]];

export function DiagramPanel({ flow, apply }: PanelProps) {
  return (
    <>
      <p>Choose a box, an arrow or a group in the drawing to change it.</p>
      <button className="secondary" onClick={() => apply({ do: "add", after: null })}>
        <Plus />
        Add a box
      </button>
      <fieldset>
        <legend>Direction</legend>
        <div className="choices">
          {DIRECTIONS.map(([direction, name]) => (
            <button key={direction} aria-pressed={flow.model.direction === direction} onClick={() => apply({ do: "direction", direction })}>
              {name}
            </button>
          ))}
        </div>
      </fieldset>
      <Words
        label="Title for screen readers"
        words={flow.model.accTitle}
        hint="Not shown in the drawing."
        isOneLine
        change={(words) => apply({ do: "title", words }, "title")}
      />
    </>
  );
}

