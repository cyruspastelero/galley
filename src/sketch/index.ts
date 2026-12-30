/** What the command line uses. The build packs this file and Mermaid into dist/sketch, so an installed Galley does not need Mermaid. */
export { SCREEN_ITEMS, iconGroups, iconItems } from "./catalogue.js";
export { examples } from "./examples.js";
export { builtInIcons, type IconSet } from "./icons.js";
export { checkDiagram, type CheckedDiagram, type Finding } from "./lint.js";
export { checkIcon, withOwnIcons, type OwnIcons } from "./own-icons.js";
export { svgFile } from "./svg-file.js";
