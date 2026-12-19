---
name: CLI
description: "Entry point that wires compiler, storage, access policy, and wire surfaces"
links:
  - to: /architecture/compiler
    type: depends-on
    description: "Every command except `init` runs the compiler at boot — a graph is recompiled each time a CLI command starts"
  - to: /architecture/access-policy
    type: depends-on
    description: "`dev` and `mcp` construct the policy at boot and hand it to the wire surface they serve; `publish` skips this since its output is read-only"
  - to: /architecture/mcp
    type: depends-on
    description: "`spandrel mcp` is the CLI command that boots the MCP server over stdio; `mv` and `rm` are CLI peers of MCP write tools"
  - to: /architecture/rest
    type: depends-on
    description: "`spandrel dev` boots the REST surface plus the watch loop and per-node static routes"
---

# CLI

The `spandrel` binary is the entry point. Each command wires a different subset of subsystems together — there is no shared daemon. A graph is recompiled each time a server boots.

Commands:

- **init** — scaffold a new knowledge repo (prompts for name and description)
- **init-mcp** — emit MCP client config JSON for editors that consume MCP servers
- **compile** — compile and validate the graph; print nodes, and warnings [by level](/architecture/compiler); exit
- **dev** — compile, watch for file changes, serve the [REST](/architecture/rest) wire surface and the web viewer. Listens on `127.0.0.1:4000` by default (`PORT` sets the port); `--host <addr>` opts in to other interfaces
- **mcp** — compile, watch, serve the [MCP server](/architecture/mcp) over stdio. `--jev` adds the `collect_context` tool ([guided traversal](/architecture/guided-traversal)); it needs `TYPESAFE_API_KEY` and sends graph content to the TypeSafe API. `--jev-model <name>` overrides the model.
- **publish** — emit a static bundle (`graph.json` + SPA) for hosting on a CDN
- **mv** — rename or move a node, rewriting every referrer's frontmatter links automatically. Previews the edit plan; requires `--yes` to mutate the filesystem. `--dry-run` previews and exits 0.
- **rm** — delete a node and its subtree. Refuses by default when inbound declared-link referrers exist; `--cascade` strips dead link entries from every referrer's frontmatter before deleting. Previews the edit plan; requires `--yes` to mutate.
- **audit** — query and filter the advisory audit findings produced during compile. Compiles the graph, runs the audit pass, and prints the resulting `ValidationWarning` set by [level](/architecture/compiler): wrong answers, then missed answers, then polish, and within a level the pages most others link to first. Flags: `--kinds <list>` (comma-separated audit types), `--format human|json`, `--node <path>` (limit to a single node), `--severity all|advisory|warning` (today every finding is advisory; reserved for future tuning). JSON keeps the order the checks produced the findings in. `--priority` prints a queue of pages instead, scored by number of findings, incoming links and age. Exits 0 in all normal cases — audit is advisory, never blocks.

Both `dev` and `mcp` construct the [Access Policy](/architecture/access-policy) at boot and pass it to the wire surface they serve. They read `_access/config.yaml` once, so restart them after a change. If the file has a mistake that could show more than you meant, `dev`, `mcp` and `publish` stop and say what to fix. `publish` applies the policy once, at build time, for the anonymous actor: nodes the public cannot see are dropped and the rest are shaped to the public's level before the static bundle is written. Warnings that say anything about a hidden page are left out of the bundle, and so are links and other addresses of hidden pages in frontmatter. The text of visible pages is published [as written](/architecture/access-policy). `mv` and `rm` mutate the filesystem directly and are the CLI peers of the [MCP](/architecture/mcp) `move_thing` and `delete_thing` write tools — both surfaces consume the same underlying mutations primitive (cascade-rewrites declared links; surfaces inline-mention warnings as `danglingMentions`).

The `dev` server exposes per-node static routes alongside the full REST surface:

- `/{path}.md` — render a single node as its raw markdown source
- `/{path}.json` — return a single node as its full JSON object

The root node is reachable at `/.md` and `/.json`, avoiding collision with the compiler's `index.md` convention. These routes are also emitted as static siblings by `publish`, so any consumer that can `curl` a URL can pull a node without an MCP client.

### Raw routes are the author's ungated view

On the `dev` server, `/graph.json`, `/{path}.md`, and `/{path}.json` are **not** gated by the Access Policy: they serve every node with its body, description, and frontmatter, as the author sees the files on disk. Only the REST routes (`/node`, `/content`, `/search`, `/graph`, `/linkTypes`) shape responses through the policy. (The `publish` siblings at the same paths *are* policy-shaped — they are built from the filtered public graph.)

Because of that, `dev` binds to loopback (`127.0.0.1`) by default, so the raw routes are reachable only from the author's machine. `spandrel dev <path> --host <addr>` binds another interface (e.g. `--host 0.0.0.0` inside a container); when the address is not loopback, `dev` prints a warning that the raw routes are ungated. Do not expose `dev` to anyone who may not read the whole graph — host a `publish` bundle or a policy-gated server instead.

`mcp` speaks stdio and opens no network listener. No other command listens on a port.

The CLI does not yet expose read commands (e.g. `spandrel get /path`, `spandrel search`). For terminal-driven querying, point a REST client at a running `dev` server, or `curl` the per-node routes.

See `src/cli.ts` for the implementation.
