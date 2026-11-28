declare module 'markdown-it' {
  export default class MarkdownIt {
    constructor(options?: { html?: boolean; linkify?: boolean; breaks?: boolean })
    disable(rules: string[]): MarkdownIt
    render(markdown: string): string
  }
}
