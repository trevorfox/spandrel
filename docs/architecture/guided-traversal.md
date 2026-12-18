---
name: Guided traversal
description: Optional one-call graph walk — the agent names a start and a goal, a fast decision model picks which nodes to follow and open, and a policy-filtered context pack comes back; off by default because it sends graph content to a third party
links:
  - to: /architecture/mcp
    type: relates-to
    description: Surfaces as the `collect_context` tool, registered only when the host supplies a decision provider
  - to: /architecture/access-policy
    type: depends-on
    description: Filters every candidate before the decision model sees it, and gates bodies separately from descriptions
  - to: /patterns/authorship
    type: depends-on
    description: The walk chooses nodes from names, descriptions, and edges before reading any body, so label quality sets its ceiling
---

# Guided traversal

An agent normally walks a graph one tool call at a time: orient, narrow, resolve. Each step costs a model round trip and leaves intermediate listings in the agent's context. Guided traversal runs that walk behind a single call.

The work is split:

- **The agent** decides where to enter (`start`) and what it needs (`goal`).
- **A decision provider** — a small, fast model that answers typed questions — judges each candidate: open it? walk past it? is the set complete? At the end it reads the strongest candidates side by side, with an excerpt of each body, and picks the one that best answers the goal.
- **The runtime** enforces access, prevents cycles, applies budgets, and reads bodies. It also seeds the first hop with nodes that match the goal's keywords, so a walk from a broad start can reach a deep node, and keeps walking past the hop limit while nothing has been opened.

The result is a **context pack**:

- **Nodes** — the one to three nodes that best answer the goal, with their content: one when the final pick is clear, up to three when it is not, none when no candidate looks like it holds the answer.
- **Incoming links on each node** — the typed links pointing at an opened node, listed on that node with the full count (`incoming.total`). This answers "where is X used?" on X itself. When the list is shorter than the count, `incoming.more` gives the one `get_references` call for the rest.
- **Edges** — the other typed links: out of opened nodes, and to and from the runner-ups. Links written in a node's body are left out of both: the body is in the pack, so they are already there.
- **Candidates** — the other relevant nodes, best first, with descriptions, for the agent to open if it needs them.
- **Coverage** — the paths that were inspected, which matters when the answer is "there isn't one". Paths only: the decision model read their descriptions, and the main model can open any of them.

On the MCP surface the pack is rendered as YAML. Agent clients cut off large tool results, so the MCP tool trims the pack to about 45,000 characters: first coverage, then edges, then incoming lists (weakest node first; `total` and `more` still show what was cut), then the weakest nodes, which become runner-ups. Every list is capped, and the pack counts what the caps left out: `edgesOmitted`, `inspectedOmitted`, and `frontierDropped` (candidates never looked at). If any is above zero the pack is partial, so absence from it is not proof of absence.

## When to use it

Use it when the agent knows roughly where to start and needs several connected nodes. For one known node, read it directly. For "who points at X", use a reference lookup. The standard tools stay registered as the fallback.

It is experimental. In early tests on one 314-node graph it halved tool calls for a focused lookup with no loss of answer quality. Broad questions ("list every X and where it is used") showed no reliable saving, because the agent re-checked the results itself. Measure it on your own graph with the [task-fidelity harness](https://github.com/trevorfox/spandrel/tree/main/test/fidelity) before relying on it.

## Enabling it

Guided traversal is off by default. For the reference CLI, pass `--jev` and provide a [TypeSafe](https://docs.typesafe.ai) API key in the environment that launches the server:

```bash
TYPESAFE_API_KEY=... spandrel mcp ./knowledge --jev
```

A key on its own never enables the feature. If `--jev` is passed without a key, the server logs a warning and serves the standard tools. Library hosts opt in by passing a decision provider when they construct the MCP server, and can supply their own instead of Jev.

## What leaves your machine

With the bundled Jev provider, each call sends the following to the TypeSafe API:

- the goal text
- the path, name, and description of candidate nodes
- the type and description of the edges that led to them
- an excerpt (600 to 2,400 characters) of the body of each of the 20 strongest candidates, so the model can rank them

Do not enable it on a graph whose content may not be shared with that provider.

## Access

The [access policy](/architecture/access-policy) runs before the decision provider does. Nodes below `description` never reach the provider, the pack, or the coverage record. Nodes at `description` can be walked through but their bodies are never opened or sent. Whatever the requesting actor can read may be sent, so the policy limits exposure but does not replace the decision to opt in.

## Failure

If the provider errors or times out, the tool returns the error with a pointer to the standard tools. The server keeps running.

See `src/traversal/design.md` for the reference implementation.
