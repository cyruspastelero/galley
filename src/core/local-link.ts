/** A trailing slash distinguishes a folder, including the root, from a document. */
export function link(path: string) {
  return "#/" + path.split("/").map(encodeURIComponent).join("/");
}

/** A file URI identifies the local item even after Galley restarts on another port. */
export function localId(absolute: string, folder: boolean) {
  const windows = /^[a-z]:\\/i.test(absolute);
  const parts = absolute.split(windows ? "\\" : "/");
  const prefix = windows ? "/" + parts.shift() + "/" : "";
  const path = prefix + parts.map(encodeURIComponent).join("/");
  return "file://" + path + (folder && !path.endsWith("/") ? "/" : "");
}

/** A link for this computer. Only an already authorized browser can open the docs. */
export function localLink(workspace: string, path: string, origin = location.origin) {
  // Keep the destination intact when an agent wraps the link in Markdown.
  const route = link(path).replace(/[!'()*]/g, (character) => "%" + character.charCodeAt(0).toString(16).toUpperCase());
  return origin + "/?workspace=" + encodeURIComponent(workspace) + route;
}
