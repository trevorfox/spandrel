---
name: Local Development
description: spandrel dev — in-memory compilation, no setup, single user
links:
  - to: /architecture/compiler
    type: depends-on
    description: Local dev recompiles on every restart and watches for file changes — markdown is the source of truth, the compiler is in the request path
  - to: /architecture/storage
    type: relates-to
    description: Local dev uses the in-memory backend — zero setup, ephemeral, rebuilt from markdown on every restart
---

# Local Development

`spandrel dev <path>` compiles the knowledge graph into memory and starts a local [REST](/architecture/rest) + [MCP server](/architecture/mcp). No database, no configuration, no setup.

The [compiler](/architecture/compiler) watches for file changes and recompiles affected [nodes](/content-model/nodes) on save. The graph is rebuilt from markdown on every restart — the source files are the source of truth.

This mode is for authoring: writing content, testing structure, exploring the graph via MCP. Single user, single machine, ephemeral [storage](/architecture/storage).

The dev server listens on `127.0.0.1:4000` by default. Its raw routes (`/graph.json`, `/<path>.md`, `/<path>.json`) are the author's ungated view and bypass the [Access Policy](/architecture/access-policy); only the REST routes are gated. Pass `--host <addr>` to listen on another interface (for example `--host 0.0.0.0` in a container) — `dev` warns when that address is not loopback. See [CLI](/architecture/cli) for details.

## Scaffolding a new graph

```bash
spandrel init my-graph --mode=graph
cd my-graph
spandrel dev .
```

`--mode=graph` produces a bare knowledge graph (no Claude Code plugin shell). For a plugin instead, see [/deployment/claude-plugin](/deployment/claude-plugin) — `spandrel init` defaults to plugin mode.
