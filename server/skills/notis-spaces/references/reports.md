# Notis Reports

Every new page or report is a view in a Space: its HTML canvas, with its own
source, data declarations and memory policy. Standalone HTML pages (an HTML file
saved on a note) are retired: no tool saves or updates one, and the native file
upload refuses an agent's HTML file (`html_page_retired`).

- **One-off page or finished report** (a self-contained layout, a review, a run
  summary): a view in the Space the user names or the work belongs to, else a
  Space of its own. See [Create a page or report](#create-a-page-or-report).
- **Interactive report** (typed params such as a period, live data reads): the
  same, with typed params and live reads. Editing one report must not replace an
  unrelated view.

Pages and reports saved before stay readable where they are, mostly in Notis
Notes: HTML pages open full screen and preserved report records render as
reports. Read and share them; never rewrite them. If sibling references are
unavailable in your harness, load `notis-spaces` by name.

## Read an existing report

Use native data tools when they answer the question. For live figures, charts,
filters, HTML or visual inspection, load `notis-spaces` and follow its
[Read and render](reading.md) guide (hosted MCP:
`notis://docs/notis-spaces/references/reading.md`).

Resolve the exact report period and current view link with `LOCAL_NOTIS_FIND_VIEWS`,
then render it with `LOCAL_NOTIS_RENDER_VIEW`. Inspect Markdown and image output.
Reading does not regenerate historical figures or authorize source/data changes.

## Saved pages from before

A page saved as an HTML file (Notes types "HTML page" and "Report") is read only
for agents. A correction or a new version is a new Space view: build it as below,
keep the original, and link the two when the user wants. Only when asked, use
Share on an existing page to create a public link for it; a report preserved from
before Spaces cannot be shared. Never save a page outside a Space: no website,
public paste or file host, or sandbox download link.

## Create a page or report

1. Reconcile identity first. Find the existing report Space for a requested
   correction. Preserve the selected identity and revision; a similarly named
   report is not the same artifact.
2. For a new independent report, follow `notis-spaces` [View authoring](views.md),
   [Design](design.md) and [Delivery](release.md).
   Declare the report's period/selection as typed params, its real data in `shows`
   or declared actions, clear source context, and a suitable memory policy.
3. Choose captured results, live reads or both according to the user's request.
   Historical results stay captured unless revision was requested. Keep units,
   periods, method and source links visible. Provide `<RenderChartData>` with the
   actual chart values for precise Markdown extraction.
4. Build, verify with fictional fixtures and inspect EN/FR at 390px/1440px. Then
   deploy the checked source within the user's authorization, read back its revision
   and render the actual saved view. A preview is not the deliverable of record.
5. Return the current view-qualified link and the exact verification boundary.
   Store publication is separate from saving the authorized report Space update.

## Optional passive feedback

Use [Context sharing](context.md) for selected text,
comments or annotations the user wants to bring back to an agent. Feedback is
reference context, not execution approval, and does not itself send a message.
