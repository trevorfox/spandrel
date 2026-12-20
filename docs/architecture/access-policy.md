---
name: Access Policy
description: The single enforcement contract for read shaping and write gating across all wire surfaces
links:
  - to: /architecture/access
    type: relates-to
    description: Enforces the identity tiers, access levels, and read-write axes defined here — this node is the contract, /architecture/access is its concept vocabulary
  - to: /architecture/mcp
    type: relates-to
    description: MCP wire surface defers all read shaping and write gating to this policy before serializing or accepting any request
  - to: /architecture/rest
    type: relates-to
    description: REST wire surface defers all read shaping and write gating to this policy — peer of MCP, same enforcement point
---

# Access Policy

The Access Policy is the single enforcement contract for both read shaping and write gating. Every wire surface — [MCP](/architecture/mcp), [REST](/architecture/rest), [CLI](/architecture/cli), any future surface — calls into the same policy before serializing a response or performing a write. One policy, one set of rules, one place to audit.

## What the policy answers

Every conformant Access Policy answers four questions, two for reads and two for shaping:

- **Resolve level** — given an actor and a path, return the [access level](/architecture/access) that actor has at that path.
- **Check write** — given an actor and a path, return whether that actor can modify the node at that path.
- **Shape node** — given a node and an access level, trim the node to what's visible at that level. Returns null if the level is `none`.
- **Shape edge** — given an edge and the actor's levels on its two endpoints, trim the edge to what's visible. Returns null if the actor can't see either endpoint, or if the edge is a body-derived `mentions` link and the actor can't read its source's body.

Together these answer everything a wire surface needs: what to include in a response, and whether to allow a write.

## Actor

The actor is the entity making a request. The framework defines its shape; wire surfaces extract it from each request using whatever auth scheme the implementation chose.

Three tiers:

| Tier | Meaning |
|---|---|
| anonymous | No claim of identity. Default for unauthenticated requests. |
| identified | Asserted identifier (typically email), unverified or weakly verified. Supports lead-capture flows — "give me your email and I'll show you the whitepaper." |
| authenticated | Verified via the implementation's auth scheme. |

Authenticated actors may carry roles. The framework defines no standard role names — implementations and graph owners declare their own.

## Invariants

Every conformant implementation preserves these:

- **Layering** — write authority requires read access at level `content` or higher. Writing without the ability to read what's being written is forbidden.
- **Monotonicity** — information visible at a level is also visible at all higher levels. Higher access never hides information.
- **Null shaping** — shaping a node at level `none` returns null. There is no "redacted shell" state distinct from invisibility.
- **Read–write orthogonality** — read level and write capability are independent axes. Write is not a level above traverse; it is a separate gate.
- **Exists reveals path and name only** — at level `exists` an actor learns that a node is there and what it is called, never its description, structure, body, or history. This holds wherever the node appears in a response: as the requested node, as a child in a listing, or as the far end of a link.
- **Mentions follow the body** — an inline `[text](/path)` link compiles to a `mentions` edge that exposes the structure of its source's body. It is visible only to an actor with `content` on the source node, in either direction: a node's outgoing mentions need `content` on that node, and its incoming mentions need `content` on each mentioning node.
- **Child lists hold visible paths only** — any list of child paths (a node's `children`, or a child summary's own `children`) contains only paths the actor holds at least `exists` on. A hidden node is never revealed by being listed under a visible parent.

## What each level reveals on the wire

Wire surfaces shape every node they serialize — the requested node, each child, each link endpoint — by the actor's level on *that* node:

| Level | Revealed |
|---|---|
| `exists` | Path and name |
| `description` | Adds description, structural metadata (type, depth, parent, children), and link edges with their type and description |
| `content` | Adds the body and history metadata (created, updated, author) |
| `traverse` | Same fields as `content` |

A link edge is visible when both endpoints are at least `exists`; its far endpoint's description comes along only when the actor holds `description` or higher on that endpoint.

Body-derived `mentions` edges are the exception to the endpoint rule: they additionally need `content` on their source node, on every wire surface (MCP, REST, and the static `publish` bundle). Child path lists are filtered the same way everywhere: `shapeNode` returns a node's `children` as stored, and the wire surface drops paths the actor cannot see before serializing.

## Wire surface contract

Every wire surface must:

1. Construct an actor from the request. The mechanism is per-surface and per-implementation.
2. For reads — call the policy to resolve the level, then shape the node or edge before serializing.
   Derived reads (search, filtering, ranking) are held to the same bar: a result may only match on, or quote, information the actor could read directly. A node whose body the actor cannot read must not match on body text, and an edge whose endpoint the actor cannot see must not surface as a match. Otherwise the result itself becomes an oracle for the hidden information.
   Validation warnings are derived too. A warning goes to a reader only if they hold `content` on the page it is on and may see everything else it says: the pages it names, the rules it quotes, the links it counts. Otherwise it is left out whole, and so is one whose subject cannot be told. A surface must not show a total that includes warnings it left out.
   Frontmatter can name other pages as well. A surface that sends it leaves out links to pages the actor cannot see, and any other value that is the address of one (an `author`, a list of related pages).
3. For writes — call the policy to check write authority before performing the write. If denied, return the surface's idiomatic forbidden response.
4. Treat write authority as gated solely by the policy. The protocol does not gate independently.

This is the property the framework reaches for: one policy, one enforcement point, every surface consistent.

## When the rules cannot be read

No `_access/config.yaml` means no rules: everyone can read every page. A file that is there but cannot be used must never mean the same. `publish`, `dev` and `mcp` then stop and say what is wrong, and `publish` leaves earlier files as they are. This also goes for a smaller mistake that would show more than was meant, such as a misspelled `deny`, and for a file that is a link out of the graph's folder. A mistake that shows less, such as a path that matches no page, is printed as a warning. A host with its own way of loading rules should do the same: without rules it can read, serve nothing, or keep the last good rules.

## What the policy does not check

The policy hides pages. It does not read what a visible page says. If the text of a visible page mentions a hidden one, in the body, the description or a sentence in another field, readers see it as written. That includes inline links: `[the plan](/internal/plan)` stays in the text, with its label and path, although it is not listed as a link and does not open for them. Write the text of a page for everyone who can read that page.

## Surfaces outside the policy

One served surface deliberately bypasses the policy: the `dev` server's raw routes (`/graph.json`, `/<path>.md`, `/<path>.json`). They are the author's own view of the files — equivalent to reading the markdown on disk — and are reachable only from the local machine by default, because `dev` binds to loopback unless started with `--host`. Exposing them on another interface is an explicit opt-in that `dev` warns about. Everything else that serves the graph — MCP, REST, and the `publish` bundle — goes through the policy. See [CLI](/architecture/cli).

## Wire access vs file access

The Access Policy governs **wire access**, not file access. Local edits to markdown files via an editor, the file system, or `git pull` bypass the policy entirely — those are governed by file system permissions. The policy applies only at served boundaries.

This means editing a file with `vim` is always allowed; writing through MCP or REST is gated. Editing `_access/config.yaml` directly is also allowed at the file level — the policy source is intentionally self-modifying, the same way `/etc/sudoers` is editable by root.

## Reference implementation

See `src/access/design.md` for implementation specifics: where the policy is stored, how identification is established, default behaviors, and how configuration maps to per-path access.
