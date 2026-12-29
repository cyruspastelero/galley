import { examples } from "../../../src/sketch/examples";

const nameOf = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1).replaceAll("-", " ");

/** For an empty diagram: a finished one to change. */
export function Starters({ pick }: { pick: (code: string) => void }) {
  return (
    <fieldset className="starters">
      <legend>Start from an example</legend>
      {examples.map(({ kind, use, code }) => (
        <button key={kind} onClick={() => pick(code)}>
          <strong>{nameOf(kind)}</strong>
          <small>{use}</small>
        </button>
      ))}
    </fieldset>
  );
}
