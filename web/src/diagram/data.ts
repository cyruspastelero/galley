import { newlineOf } from "./text";

/** The settings in `A@{ shape: doc, label: "Bill" }`. */
export interface Setting {
  key: string;
  start: number;
  valueStart: number;
  end: number;
}

const KEY = /([\w-]+)[ \t]*:[ \t]*/y;
const VALUE = /"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s,{}"'[\]|>&*!][^,{}\r\n]*/y;

/** Null when it is written in a way this cannot follow. */
export function readData(source: string): Setting[] | null {
  if (!source.startsWith("@{") || !source.endsWith("}")) return null;
  const settings: Setting[] = [];
  let at = 2;
  for (;;) {
    at += /^[\s,]*/.exec(source.slice(at))![0].length;
    if (at === source.length - 1) return settings;
    KEY.lastIndex = at;
    const key = KEY.exec(source);
    if (!key) return null;
    VALUE.lastIndex = KEY.lastIndex;
    const value = VALUE.exec(source);
    if (!value) return null;
    const end = value.index + value[0].trimEnd().length;
    settings.push({ key: key[1]!, start: at, valueStart: value.index, end });
    at = end;
  }
}

export function setData(source: string, key: string, value: string): string | null {
  const settings = readData(source);
  if (!settings) return null;
  const known = settings.findLast((setting) => setting.key === key);
  if (known) return source.slice(0, known.valueStart) + value + source.slice(known.end);
  const last = settings.at(-1);
  if (!last) return `@{ ${key}: ${value} }`;
  const inside = settings.slice(1).map((setting, index) => source.slice(settings[index]!.end, setting.start)).join("");
  const isLines = /[\r\n]/.test(source) && !inside.includes(",");
  const indent = /[ \t]*$/.exec(source.slice(0, last.start))![0];
  return source.slice(0, last.end) + (isLines ? newlineOf(source) + indent : ", ") + `${key}: ${value}` + source.slice(last.end);
}

/** Empty when nothing is left. */
export function dropData(source: string, key: string): string | null {
  const settings = readData(source);
  const index = settings?.findIndex((setting) => setting.key === key) ?? -1;
  if (!settings || index < 0) return null;
  if (settings.length === 1) return "";
  const next = settings[index + 1];
  const from = next ? settings[index]!.start : settings[index - 1]!.end;
  return source.slice(0, from) + source.slice(next ? next.start : settings[index]!.end);
}
