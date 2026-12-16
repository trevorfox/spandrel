---
name: Collections
description: Top-level collections as domain nouns — structuring entity types during onboarding
links:
  - to: /content-model/nodes
    type: relates-to
    description: A collection is a composite node whose children share a common shape — its `index.md` is a node, its members are nodes, and the directory itself is the address
  - to: /content-model/design-md
    type: relates-to
    description: A collection's DESIGN.md is the contract for members — required frontmatter, expected links, anti-patterns, and (optionally) `schema:` + `graph:` validation blocks
  - to: /patterns/frameworks
    type: relates-to
    description: When a user has no native structure yet, a framework (Dunford, OKRs, RACI, bowtie, 5-whys, service blueprint) can seed the top-level collection vocabulary
---

# Collections Pattern

Top-level collections are your nouns — the major entity types in your domain. Decide these upfront during onboarding. They establish the vocabulary of your graph.

When the user's native structure is unclear, a decomposition [framework](/patterns/frameworks) can seed the top-level shape — Dunford positioning, OKRs, a service blueprint, or similar.

## What makes a good collection

- It represents a **category of Things**, not a single Thing
- You can describe what a "well-formed member" looks like
- Members share a common shape (similar frontmatter fields, similar link types)
- Other collections link to its members frequently

## Common collections by domain

**Consulting / agency:**
`/clients/`, `/projects/`, `/people/`, `/deliverables/`, `/decisions/`

**Engineering / platform:**
`/services/`, `/teams/`, `/decisions/`, `/incidents/`, `/runbooks/`

**CRM / sales:**
`/contacts/`, `/companies/`, `/deals/`, `/communications/`

**Research / knowledge base:**
`/topics/`, `/sources/`, `/findings/`, `/questions/`

**Product:**
`/features/`, `/specs/`, `/users/`, `/feedback/`, `/releases/`

## Structure

Every collection has:
- `index.md` — describes what the collection contains and why these Things belong together
- `design.md` — describes what a well-formed member looks like (frontmatter shape, expected links, anti-patterns)

```
clients/
├── index.md          # "Our client accounts and engagement history"
├── design.md         # "A client Thing should have: industry, status, account_lead link..."
├── acme-corp/
│   └── index.md
└── globex/
    └── index.md
```

## Keep the index lean

A collection's `index.md` is read on the way to its members, so its body competes with theirs for the agent's context. Describe the space and how its members differ, then put the detail in the members.

**Good:** a few paragraphs on what the collection covers, with each topic in its own child.
**Bad:** a 3,000-token `/positioning/index.md` that holds every argument, next to thin children.

When one node gathers dozens of direct children or links, group them into sub-collections with a real theme. `/clients/acme/incidents/` gives a reader one choice to make where twenty sibling incidents give twenty. Group by meaning, not to hit a number.

## Guidelines

- **3-7 top-level collections** is the sweet spot. Fewer means overloaded categories. More means the root is hard to navigate.
- **Name collections as plural nouns.** `/clients/` not `/client/`. The directory name is the category.
- **Cross-collection links are the graph.** A person links to clients. A project links to people. These lateral connections are what make it more than a file tree.
- **Collections are recursive.** A collection can contain sub-collections: `/projects/active/`, `/projects/archived/`.
