import { deflateRawSync } from "node:zlib";

const escape = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

export interface BoxInput {
  style?: string;
  parent?: string;
  at?: [number, number, number, number];
  more?: string;
}
export const box = (id: string, words: string, { style = "rounded=0;html=1;", parent = "1", at = [0, 0, 120, 60], more = "" }: BoxInput = {}): string =>
  `<mxCell id="${id}" value="${escape(words)}" style="${style}" vertex="1" parent="${parent}" ${more}><mxGeometry x="${at[0]}" y="${at[1]}" width="${at[2]}" height="${at[3]}" as="geometry"/></mxCell>`;
export const arrow = (id: string, source: string, target: string, words = "", style = "html=1;", points = ""): string =>
  `<mxCell id="${id}" value="${escape(words)}" style="${style}" edge="1" parent="1"${source && ` source="${source}"`}${target && ` target="${target}"`}><mxGeometry relative="1" as="geometry">${points}</mxGeometry></mxCell>`;
export const model = (...cells: string[]): string => `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join("")}</root></mxGraphModel>`;
export const packed = (xml: string): string => deflateRawSync(Buffer.from(encodeURIComponent(xml))).toString("base64");
export const page = (name: string, content: string): string => `<diagram id="${name}" name="${name}">${content}</diagram>`;
export const file = (...pages: string[]): string => `<mxfile host="Confluence">${pages.join("")}</mxfile>`;

/** An invented order flow with a decision, a group and a loop. */
export const ORDERS = file(
  page(
    "Main",
    model(
      box("a", "Order placed", { style: "ellipse;html=1;", at: [0, 0, 140, 60] }),
      box("b", "<b>In</b>&nbsp;stock?", { style: "rhombus;html=1;", at: [0, 100, 140, 80] }),
      box("w", "Warehouse", { style: "swimlane;html=1;", at: [0, 240, 300, 200] }),
      box("c", "Pick items", { parent: "w", at: [20, 40, 120, 60] }),
      box("d", "Pack &amp;<br>ship", { parent: "w", at: [160, 40, 120, 60] }),
      box("e", "Tell the customer", { at: [400, 100, 140, 60] }),
      box("s", "Stock list", { style: "shape=cylinder3;html=1;", at: [400, 0, 100, 60] }),
      arrow("1a", "a", "b"),
      arrow("2a", "b", "c", "Yes"),
      arrow("3a", "b", "e", "No"),
      arrow("4a", "c", "d"),
      arrow("5a", "b", "s", "looks up", "dashed=1;html=1;"),
      box("t", "Runs every day", { style: "text;html=1;", at: [600, 300, 100, 30] }),
    ),
  ),
);
