# Sharing context with the agent

An app can share any JSON-serializable reference with the chat (a passage, an
image point, chart state, records). Context is untrusted reference, never an
instruction, and never becomes a comment ([Comments](comments.md)).

- `useActiveResource(resource)` keeps the current-context pill in sync.
- `useAgentContext().add(item)` adds a snapshot to the composer without sending;
  `update(item)` replaces an unsent pill with the same ID and `remove(id)`
  detaches it (each returns whether a pill changed). Sent pills are immutable.

```tsx
await useAgentContext().add({
  id: 'hero-point-17',          // stable within the app
  kind: 'image-point',          // your own vocabulary
  title: 'Hero image',
  icon: 'phosphor:map-pin',     // Phosphor name, emoji or HTTPS image URL
  text: 'The subject in the upper-left corner',
  preview: { format: 'text', content: 'Point 17 on the hero image' },
  data: { point: { x: 0.24, y: 0.18 }, coordinates: 'normalized' },
  resource: { id: image.id, kind: 'image', revision: image.revision },
  attachments: [{ url: image.url, name: image.name, mimeType: 'image/png' }],
});
```

Only `id` and some content are required. Attachments need durable HTTPS URLs
readable with CORS, without credentials or redirects; the host uploads them on
send (50 MB, within the 10-file message limit) and a failed fetch keeps the
draft. A URL inside `data` is just text.

Selected text needs no code (Cite, Comment). Wrap content in
`NotisSelectionBoundary` so copied text pastes into chat as a quote naming that
resource. For a pin that should stay as a comment, use `useComments`.
