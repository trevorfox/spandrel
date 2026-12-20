# Access — design

Reference implementation of the [Access Policy](../../docs/architecture/access-policy.md) contract. Wraps the policy spec into a concrete TypeScript class with config loading, role resolution, and the conformance suite.

## Files

- `policy.ts` — `AccessPolicy` class. Implements the four contract methods: `resolveLevel`, `canWrite`, `shapeNode`, `shapeEdge`, `seesEverything` and `resolveUnknownPage`. Stateless after construction.
- `types.ts` — `Actor`, `AccessLevel`, `AccessConfig`, `Policy`, `ShapedNode`, `ShapedEdge`. The Actor is three-tier (anonymous / identified / authenticated), per the access-policy spec.
- `config.ts` — `readAccessConfig(rootDir)` reads `_access/config.yaml` and tells a missing file from one that cannot be used. `requireAccessConfig` is the same for commands, and throws. `loadAccessConfig` is the older function that returns null for both; nothing in this package uses it.
- `check.ts` — what is wrong with a config, in plain words. See [Mistakes in the config](#mistakes-in-the-config).
  `policyAudiences(config)` in `policy.ts` lists one actor per audience, for checks that must hold for every reader.
- `warnings.ts` — `shapeWarnings`: the warnings an actor may see. Every surface that sends warnings to a reader uses it. See below.
- `frontmatter.ts` — `shapeFrontmatter`: a page's frontmatter without what names hidden pages. `shapeAuthor`: the same for the `author` a surface sends on its own. See below.
- `conformance.ts` — `runAccessPolicyConformance(factory)` runs the four invariants against any AccessPolicy implementation. The default factory uses this package's class.

## Warnings

A warning on a visible page can still give a hidden one away: it names the page, quotes a rule from its `DESIGN`, or counts links to it. `shapeWarnings` decides from a table (`BY_TYPE`, `BY_SUBKIND`) that says what each type speaks of besides its own page. A new warning type does not compile until it has an entry.

- **Left out whole, not reworded.** A reworded warning ("has a child not mentioned in its content") still says that something is hidden, and there would be a second set of messages to keep safe. It would also have to change `data`, `linkType` and finding identity. A warning exists to be acted on, and this reader cannot act on it.
- **`content` on its own page**, as for `validate`: warnings quote descriptions, frontmatter and body text.
- **The pages it names**: `exists` where the warning only speaks of a link (the rule for showing a link), `content` where it tells what the other page says (duplicates, conflicts, judged links).
- **Rules from a `DESIGN`**: `content` on that page.
- **Counts, and claims that there are none** (`orphan_node`, `staleness.high_fanin`, `staleness.linked_newer`, `missing_required_link` and others): only for readers who can read every page. If `orphan_node` were shown whenever it is true, a page with no visible links and no warning would have a hidden link.
- **In doubt, out.** The message is checked even when there are fields, since it is what people read. One that does not read as Spandrel wrote it, or a type Spandrel does not have, is left out.
- **A page that is not in the graph** has no metadata. `resolveUnknownPage(actor, path)` then gives nothing through a rule that depends on metadata, such as a deny rule.
- **Whoever may see everything** (`seesEverything`) gets every warning, unread. This is read from the config, so it applies only to the plain class. A host that overrides `resolveLevel` or `shapeEdge` has rules the config does not show, also when there is no config: each warning is then checked through those methods, for every reader. Types Spandrel does not have are left out for everyone there, unless the host overrides `seesEverything` as well.

The `dev` server's raw `/graph.json` is the author's own view and is not filtered.

## Frontmatter

`shapeNode` returns frontmatter as stored, and it can name pages the reader may not see. The policy holds no graph, so this is a separate step, for surfaces that send frontmatter. In this package that is only `publish`. MCP and REST send `author` alone, through `shapeAuthor`.

- **`links`**: an entry stays if the link would be shown (`shapeEdge`), as in the list of links. This covers links to pages that do not exist, since a hidden page and a missing one must look the same.
- **Any other value that is an address of a hidden page** is left out, at any depth, also as `/a/b#part` or `a/b.md`. Field names are up to the author, so there is no list of fields that hold paths. A path that is no page, such as `/assets/logo.png`, is judged by the nearest page above it and otherwise kept: it may be a file or a route of the site.
- **An object that holds such an address goes as a whole**, because the rest of it is about that page. So does a list or field with nothing left in it: an empty `links` would say that there were some.
- **Text is left alone**: the body, descriptions, and sentences in other fields. The author wrote it for the readers of that page, and cutting words out would change what it says. Inline links in the body stay too, but they are not listed as edges.

## Where the config lives

A knowledge repo opts into access control by adding `_access/config.yaml` at its root. The compiler skips `_` directories, so the file is invisible to the graph but visible to the policy at query time. When there is no file, the policy gets null and operates in **smart-default mode**:

- All reads return at level `traverse` (open).
- All writes return false (closed).

The asymmetry is deliberate: anyone running `spandrel dev` on a fresh repo can read everything, but nothing on the wire can mutate the filesystem until an explicit policy is declared.

## Config shape

```yaml
roles:
  admin:
    members: [admin@example.test]
  public:
    default: true
policies:
  admin:
    paths: ["/**"]
    access_level: traverse
    operations: [read, write, admin]
  public:
    paths: ["/guide/**"]
    access_level: description
    operations: [read]
```

Each policy is a `(role, path-glob) → (level, operations, deny?)` rule. Path globs support exact match (`/foo`), subtree match (`/foo/**`), and full graph (`/**`). Deny rules filter out nodes whose frontmatter contains specific values. A value that cannot be compared, such as a mapping where the rule expects a word, counts as denied: a mistake on a page must not show it to more readers. Dates and numbers match however they are written.

```yaml
policies:
  partner:
    paths: ["/clients/acme/**"]
    deny: { where: { tags: ["confidential", "internal-only"] } }
    access_level: content
    operations: [read]
```

Values are compared as text on both sides, so `staff: [true]` matches a page with `staff: true`.

## Mistakes in the config

A file that exists but cannot be used never counts as no file. `publish`, `dev` and `mcp` stop and say what is wrong.

- **An error is a mistake that could show more than was meant**: no usable `roles` or `policies`, a misspelled `deny`, `where`, `members` or `default`, a `deny` that hides nothing because of how it is written, or a file with the wrong name. All errors are reported at once.
- **A warning is a mistake that shows less**, or a rule that does nothing: an unknown level, a role without a policy, a path or a `deny` that matches no page. The last one can also be a rule for pages yet to come, so it cannot be an error.
- **What works as written gets neither**, also where the types ask for more: a role with nothing after its name, no `operations`, `operations: read`.
- **`dev` and `mcp` refuse to start** rather than start closed. Closed is as safe, but an empty graph sends the author looking in the wrong place, while the error names the key to fix. They read the config once, at the start, so a mistake made later changes nothing until the next start. A host that reads it again should keep the last good one and say so.

## Identification mechanism

The policy itself does not look at the wire. Each wire surface — [MCP](../rest/design.md), [REST](../rest/design.md), CLI — is responsible for constructing an `Actor` from its inbound request. This is intentional: identification is a transport concern, and the same graph can be served over multiple surfaces with different auth schemes.

Reference implementations in this package:

- **REST** — reads `X-Identity-Email` for identified, treats `Authorization: Bearer …` as authenticated. See `src/rest/actor.ts`.
- **MCP** — reads `SPANDREL_IDENTITY` env var for stdio. See `src/server/mcp.ts`.

These are sensible defaults, not contract requirements. Production deployments swap them for OAuth, mTLS, signed cookies, or whatever fits the host.

## Role resolution

When an actor carries an explicit `roles` array, the policy uses that. Otherwise it falls back to membership lookup (`actor.id` ∈ `roles[*].members`), then to the default role (`roles[*].default: true`), then to `"public"` if neither is configured. When the actor has multiple candidate roles, the policy returns the **most permissive** read level any role grants and `true` for write if **any** role permits it.

## Conformance

The six invariants are checked in `conformance.ts`. Third-party AccessPolicy implementations (a Postgres-backed policy, a JWT-claims-driven policy, an LDAP-backed policy) should pass `runAccessPolicyConformance` against their own factory. The kit asserts:

1. Every `(actor, path)` with `canWrite=true` has `resolveLevel ≥ content`.
2. Fields visible at level X are visible at every level above X.
3. `shapeNode(node, "none")` returns null for any node.
4. There exist actor pairs that share a read level but differ on write authority.
5. `shapeNode(node, "exists")` returns no field beyond `path` and `name`.
6. `shapeEdge` returns null for a `mentions` edge unless the source level is at least `content`.

If any of these fail, the surface contract is broken.
