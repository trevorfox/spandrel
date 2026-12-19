# Finding levels

Status: implemented (2026-12-19). Code: `src/audit/levels.ts`, `src/compiler/warning-types.ts`. Design: `src/audit/design.md`, "Levels".

## Problem

Spandrel reports over thirty types of warning and did not say which to fix first. A contradiction between two pages and a one-word link description looked equally urgent. Each product built on Spandrel had to invent its own order, and had to read facts such as the linked page out of message text with regular expressions, because `ValidationWarning` did not carry them.

## Contract

1. **Three levels**, by what a finding can do to an agent's answer: `wrong` (it could say something false), `missed` (it may not find the right page), `polish` (it works, but could be clearer).
2. **Every warning type and subkind has a level**, fixed per kind. Types a consumer does not know fall under `other`, at `polish`.
3. **Order**: level, then how many pages link to the page, then finding type, then score, then path. A contradiction or repetition between two pages leads with the more linked one.
4. **Identity**: two findings are the same problem when their finding type and pages match, whatever check found them and however they are worded. Checks that can fail in several ways on one page add the rule. A finding's identity never changes between versions.
5. **Start here**: the first five by rank, no page more than twice, and no finding type more than twice while there are others.
6. **Fields are the source of facts.** `subkind`, `relatedPath`, `linkType` and `data` are optional and additive. Messages stay as they are, for people and for tools that already read them.
7. **Access**: a reader gets a warning only if they may see everything it says, in its message as well as its fields. See `src/access/design.md`.

## Command line

`spandrel audit` is where findings are queried, and `spandrel compile` is the only command that prints compiler warnings such as `broken_link`, which is at the top level. Both group by level. `audit --priority` keeps its own order, because that is what the flag asks for. `dev` and `mcp` print to a log while starting up and are unchanged.

## Not included

- Levels in JSON output. A consumer gets them from the module, so there is one place they can change.
- Configurable levels. Add them when a graph needs a different order.
- One link count everywhere. `staleness.high_fanin`, `orphan_node` and `--priority` count links, not pages. Changing that changes thresholds and JSON, so it needs its own decision.
