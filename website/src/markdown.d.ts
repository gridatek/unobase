/** A Markdown file, imported as its text (the build's loader for .md, in project.json). */
declare module '*.md' {
  const content: string;
  export default content;
}
