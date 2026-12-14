# Notis Reports

Every new page or report is a view in a Space: its HTML canvas, with its own
source, data declarations and memory policy. Standalone HTML pages (an HTML file
saved on a note) are retired: no tool saves one and the file upload refuses an
agent's HTML file (`html_page_retired`).

## Read an existing report

Use native data tools when they answer; for figures, charts or layout follow
[Read and render](reading.md). Reading never regenerates historical figures.

## Saved pages from before

A page saved as an HTML file (Notes types "HTML page" and "Report") is read only
for agents. Read and share it; never rewrite it. A correction is a new Space view
linked to the original. Never save a page outside a Space (no website, paste,
file host or sandbox download link).

## Create a page or report

Put it in the Space the work belongs to, else its own; editing one report never
replaces an unrelated view. Follow [View authoring](views.md), [Design](design.md)
and [Delivery](release.md): typed params for period and selection, real data in
`shows` or actions, units, periods and sources visible, and `<RenderChartData>`
with the chart's values. Keep historical results captured unless asked to
revise. Return the deployed view link; a preview is not the deliverable.

Selected text or annotations to bring back to an agent: [Context sharing](context.md).
