---
name: Progressive Disclosure
description: Making Things understandable at multiple levels of depth — from name to full content
links:
  - to: /architecture/access
    type: relates-to
    description: Access levels (none → exists → description → content → traverse) are progressive disclosure expressed at the governance layer — the same pattern applied to who-sees-what
---

# Progressive Disclosure Pattern

Every Thing in the graph should be understandable at multiple levels of depth. A reader (human or agent) should be able to decide whether to go deeper based solely on the description.

## The levels

1. **Name** — what is this? (`Acme Corporation`)
2. **Description** — should I care? (`Enterprise SaaS client, onboarded Q2 2025, primary account lead is Jane`)
3. **Content** — the full picture (markdown body of index.md)
4. **Children** — what's inside? (sub-Things, if composite)

## Writing good descriptions

A description answers: "Is this the Thing I'm looking for, and is it worth reading further?"

**Good:** `Enterprise SaaS client, onboarded Q2 2025, $2.4M ARR, primary account lead is Jane`
**Bad:** `Client files for Acme`

**Good:** `Quarterly architecture review process — runs first Monday of each quarter, produces decisions logged in /decisions/`
**Bad:** `Architecture reviews`

See [authorship](/patterns/authorship) for the broader discipline that covers names, descriptions, and link descriptions together.

## For index.md files (collections)

A [collection](/patterns/collections)'s index.md should summarize what's below. Not just list children — describe the space.

**Good:**
```markdown
Our active and past client engagements. Each client Thing tracks the relationship,
key contacts, active projects, and engagement history. See [design.md](design.md)
for what a well-formed client looks like.
```

**Bad:**
```markdown
- [Acme](/clients/acme)
- [Globex](/clients/globex)
```

## For agents

Agents use progressive disclosure to navigate efficiently. `get_node` gives each child's name and description, and `depth=2` adds the paths one level further down — enough to orient without reading full content. Only call `get_content` when you've found the right node.

## Path-scale: progressive disclosure across the walk

Progressive disclosure operates at two scales. Within a single node — name → description → content → children — the reader decides at each level whether to go deeper. Across a sequence of MCP calls, the *traversal itself* discloses progressively:

- **Orient** — the agent's first calls (root, top-level collections) deliver the lay of the land. What's here, what to skip, what the vocabulary is.
- **Narrow** — middle calls follow edges toward task-relevant neighborhoods. Edge descriptions point direction; the agent commits less, learns more, with each step.
- **Resolve** — final calls deliver the full content of the Thing(s) that answer the work. Further traversal would be scope creep.

Same principle, applied to the walk rather than the page. The agent walks; the graph hands it increasingly specific information at each step. See [authorship](/patterns/authorship) for what makes the descriptions and edge descriptions at each step high-signal.
