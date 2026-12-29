/** Desktop helpers need PATH and display settings, but never the Confluence account or token. */
export function desktopEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith("GALLEY_CONFLUENCE_")));
}
