import { EXPLAINER_PAGE, VALUES_BEGIN, VALUES_END, readText, scriptBetween } from './pages'

/** Parsed output of one ```values block (`parseValues`). */
export type ParsedValues = {
  target: string | null
  invalidTarget?: boolean
  source: 'run' | 'test' | 'example' | null
  entries: [number, string][]
  errors: string[]
}

/** Merged inline row text (<= 80 chars) and hover title (<= 200 chars) for one line. */
export type RowValue = {
  text: string
  title: string
}

/** Output of `drawValues(root, options)`. */
export type DrawnValues = {
  errors: string[]
  byAddress: Map<string, { values: [number, string][]; source: string }>
}

/** What the script between the `hud: values` markers of explainer/page.html defines. */
export type PageValues = {
  parseValues(source: string): ParsedValues
  valuesByRow(entries: [number, string][]): Map<number, RowValue>
  drawValues(root: ParentNode, options?: { handout?: boolean }): DrawnValues
  codeText(code: Element): string
}

/**
 * Load the four debugger-value functions from between the `hud: values` markers of
 * `explainer/page.html` and evaluate them in an isolated function scope.
 *
 * Why it exists: `explainer/page.html` ships these helpers as a classic inline script for WKWebView;
 * loading them directly between markers keeps tests pinned to the real shipped implementation
 * (issue 16, eng decision 1).
 *
 * @returns `{ parseValues, valuesByRow, drawValues, codeText }`.
 * @throws When `page.html` holds no script between its `hud: values` markers.
 */
export function loadValues(): PageValues {
  const script = scriptBetween(readText(EXPLAINER_PAGE), VALUES_BEGIN, VALUES_END)
  return new Function(`${script}\nreturn { parseValues, valuesByRow, drawValues, codeText }`)() as PageValues
}
