/**
 * v0.3 (m3) deliverable: a self-contained, screenshot-ready HTML report.
 *
 * This build implements m1 (doctor) and m2 (init / pin / audit) only. The file is
 * kept as an explicit, honest stub so the CLI can explain the boundary instead of
 * emitting a half-rendered report that looks finished.
 */

export const HTML_REPORT_AVAILABLE = false as const;

export function htmlReportUnavailableMessage(): string {
  return [
    'spanpin report --html ships in the v0.3 milestone (m3).',
    'This build implements m1 (doctor) and m2 (init / pin / audit).',
    'The audit panel in your terminal is the report for now; its verdicts are also stored in .spanpin/manifest.yaml.',
  ].join('\n');
}

export function reinjectUnavailableMessage(): string {
  return [
    'spanpin reinject ships in the v0.3 milestone (m3).',
    'This build detects laundered spans and prints their evidence, but does not inject them back.',
    'Copy the laundered constraint from the audit panel and restate it, or wait for v0.3.',
  ].join('\n');
}
