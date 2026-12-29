export interface Box {
  /** Made from its words, and the same in the Mermaid draft. */
  id: string;
  words: string;
  /** "box", "decision", "database", "table", or the name of a picture. */
  shape: string;
  group: string | null;
  /** Rows of a table or a class, when it is one. */
  rows?: string[];
  /** The layer it is on, when the page has several. */
  layer?: string;
  link?: string;
  /** Not shown in draw.io. */
  isHidden?: true;
}
export interface Group {
  id: string;
  words: string;
  kind: "group" | "lane";
  /** The group it is in. */
  group: string | null;
  /** The boxes only lie on top of it. In draw.io they are not grouped. */
  isByPosition?: true;
  /** It has no words and no outline: somebody only grouped the boxes to move them together. */
  isUnseen?: true;
  isHidden?: true;
}
export interface Arrow {
  /** A box or group. Null when this end is attached to nothing. */
  from: string | null;
  to: string | null;
  words: string;
  line: "solid" | "dashed";
  heads: "end" | "both" | "none";
  /** What an unattached end points at or almost touches. It is likely, not certain. */
  nearFrom?: string;
  nearTo?: string;
  /** The row of the table that it starts or ends at. */
  fromRow?: string;
  toRow?: string;
  /** How many on each side, in a data model. */
  marks?: string;
  /** Ends with a meaning of their own, such as "cross". */
  ends?: string;
  isHidden?: true;
}
/** Words that belong to no box. They often explain an arrow or the page. */
export interface LooseText {
  words: string;
  group: string | null;
  isHidden?: true;
}
export interface DrawioPage {
  name: string;
  /** Why nothing of it could be read. */
  unread?: string;
  /** Which way most arrows go. */
  flow: "right" | "down";
  boxes: Box[];
  groups: Group[];
  arrows: Arrow[];
  texts: LooseText[];
  /** What Galley could not read, or that is not clear in the file. */
  problems: string[];
}
