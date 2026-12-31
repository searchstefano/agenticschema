---
"@agenticschema/core": minor
"@agenticschema/server": minor
---

Experimental page graph: `toPageGraph`, `underline`, `writePageGraph` and `renderPageGraph` turn a page into entities, declared relations and numbered verbatim sentences, and write out only the ones that matter for a question or a token budget. No model involved. The server package adds `graphPages` and `--graph` (`--open`, `--query`, `--budget`, `--json`). What it does and does not gain over markdown is measured in `docs/graph.md`.
