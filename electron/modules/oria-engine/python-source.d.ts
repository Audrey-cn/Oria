/** Vite embeds the owned Python helper in the main-process bundle. */
declare module '*.py?raw' {
  const source: string;
  export default source;
}
