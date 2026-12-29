import type { KeyboardEvent, RefObject } from "react";
import type { Selection } from "./edit";
import type { Hit, Picture } from "./geometry";
import { describe, exists, nameOf } from "./naming";
import type { Flow } from "./read";

interface DrawingProps {
  picture?: Picture;
  /** Only flowcharts can be clicked. */
  flow: Flow | null;
  selected: Selection | null;
  /** The box an arrow is being drawn from. */
  from: string | null;
  area: RefObject<HTMLDivElement | null>;
  pick: (selection: Selection | null, isKeyboard: boolean) => void;
  remove: () => void;
}

export const isSame = (a: Selection | null, b: Selection) => a?.kind === b.kind && a.id === b.id;

export function Drawing({ picture, flow, selected, from, area, pick, remove }: DrawingProps) {
  function key(event: KeyboardEvent, hit: Hit) {
    if (event.key === "Enter" || event.key === " ") pick({ kind: hit.kind, id: hit.id }, true);
    else if ((event.key === "Delete" || event.key === "Backspace") && isSame(selected, hit) && hit.kind !== "group") remove();
    else return;
    event.preventDefault();
  }
  const hits = flow ? (picture?.hits.filter((hit) => exists(flow, hit) && (from === null || hit.kind === "box")) ?? []) : [];
  return (
    <div className="drawing" ref={area} tabIndex={-1} role="group" aria-label="Drawing" onClick={() => pick(null, false)}>
      {picture ? (
        <div className="paper" style={{ width: picture.width, minWidth: Math.min(picture.width, picture.width * 0.55) }}>
          <img src={picture.src} alt={flow ? "" : "The diagram as it will look in the doc"} />
          <svg viewBox={`0 0 ${picture.width} ${picture.height}`} className={from === null ? undefined : "connecting"}>
            {hits.map((hit) => (
              <g
                key={hit.kind + hit.id}
                role="button"
                tabIndex={0}
                data-hit={hit.kind}
                data-id={hit.id}
                aria-pressed={from === null ? isSame(selected, hit) : undefined}
                aria-label={from === null ? describe(flow!, hit) : `Connect to ${nameOf(flow!, hit.id)}`}
                onClick={(event) => {
                  event.stopPropagation();
                  pick({ kind: hit.kind, id: hit.id }, false);
                }}
                onKeyDown={(event) => key(event, hit)}
              >
                {hit.path && <path d={hit.path} />}
                {hit.box && <rect {...grown(hit)} rx={6} />}
              </g>
            ))}
          </svg>
        </div>
      ) : (
        <p>Nothing drawn yet.</p>
      )}
    </div>
  );
}

/** A little room around a box, so its ring does not cover its outline. */
function grown({ kind, box }: Hit) {
  const by = kind === "box" ? 4 : 0;
  const { x, y, width, height } = box!;
  return { x: x - by, y: y - by, width: width + 2 * by, height: height + 2 * by };
}
