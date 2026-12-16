---
name: MCP
description: Model Context Protocol wire surface — exposes the graph to AI agents under the access policy
links:
  - to: /architecture/access-policy
    type: depends-on
    description: Calls the policy on every read and write — MCP enforces nothing on its own
  - to: /architecture/access
    type: relates-to
    description: Constructs an actor (anonymous, identified, authenticated) from each MCP connection and passes it to the policy
  - to: /architecture/guided-traversal
    type: relates-to
    description: Optional tool that runs a multi-hop walk in one call when the host supplies a decision provider
---

# MCP

The MCP server exposes the knowledge graph to AI agents via the Model Context Protocol. It is a wire surface: it constructs an [actor](/architecture/access-policy) from each connection, calls the [Access Policy](/architecture/access-policy) to resolve read level or check write authority, and serializes shaped responses for agent consumption.

Each MCP tool corresponds to an abstract operation on the graph — read a node, traverse references, search, write a node, and so on. The tool surface is designed for agent ergonomics: structured output, [progressive disclosure](/patterns/progressive-disclosure), traversal-friendly responses where each result carries the next address.

Link lists are shaped for the reader. `context()` link entries carry the neighbour's path and name with the edge's type and description, not the neighbour's own description; inline body links (`mentions`) stay in the body rather than being repeated as outgoing entries; a declared link hides a duplicate mention of the same neighbour; and incoming lists are capped at 20 with a total count, deferring the full list to `get_references()`. Mentions are derived from a body, so they are visible only to an actor who can read that body. Node fields follow the [Access Policy](/architecture/access-policy) level table: a node the actor sees only at `exists` — requested directly, listed as a child, or at the far end of a link — shows its path and name and nothing else, and history fields (created, updated, author) need `content`.

One tool is opt-in. `collect_context` runs a multi-hop walk in a single call and returns the relevant nodes together; it is registered only when the host enables [guided traversal](/architecture/guided-traversal), which sends graph content to an external decision model.

MCP does not query the [storage layer](/architecture/storage) directly, and it does not enforce access on its own. The Access Policy is the enforcement point; MCP is a consumer of that policy, the same as [REST](/architecture/rest) or any other wire surface.

See `src/server/design.md` for the reference implementation: the specific tool list, tool schemas, and how the server wires actor construction.
