# Domain Docs

How the engineering skills consume `trendify-backend`'s domain and architectural documentation when exploring the codebase.

## Before exploring, read these

- **`docs/PRODUCT_CONTEXT.md`**: business identity (multi-vendor fashion e-commerce marketplace), multi-role shop organization (`Buyer`, `Shop Owner`, `Shop Member`, `Platform Admin`), million-user concurrency scale targets, and mission-critical invariants.
- **`GLOSSARY.md`** at the repo root: canonical ubiquitous language for system surfaces, infrastructure concepts, and product domain terms.
- **`docs/ARCHITECTURE.md`**: overall modular monorepo topology (`apps/*` vs `@libs/*`), HTTP lifecycle, CLS transaction propagation, and environment conventions.
- **`docs/adr/`**: Architecture Decision Records touching the area you are about to work in.

## File structure

Single-context modular monorepo:

```text
/
├── AGENTS.md
├── GLOSSARY.md
├── docs/
│   ├── ARCHITECTURE.md
│   ├── adr/
│   │   └── 0001-core-foundation-architecture.md
│   └── agents/
│       ├── domain.md
│       ├── issue-tracker.md
│       └── triage-labels.md
├── apps/
│   ├── client-api/
│   ├── admin-api/
│   └── worker/
│       └── AGENTS.md
└── libs/
```

## Use the glossary's vocabulary

When your output names a domain or architectural concept (in a spec, ticket title, refactor proposal, schema table/column, class name, or test description), use the exact term defined in `GLOSSARY.md`. Do not drift to synonyms that the glossary explicitly avoids.

If a needed domain concept is missing from `GLOSSARY.md`, surface it and update `GLOSSARY.md` once settled via `/domain-modeling`.

## Flag ADR conflicts

If a proposal or change contradicts an existing ADR in `docs/adr/`, flag it explicitly rather than silently overriding:

> _Contradicts ADR-0001 (...), worth reopening only if..._
