# The page graph (experimental)

A web page as entities, declared relations and numbered verbatim sentences, built without a
model, then *underlined*: written out with only the sentences worth reading.

```bash
npx @agenticschema/server --graph --query "how much does it cost" --budget 150 <url>
npx @agenticschema/server --graph --open 3 <url>     # section 3 in full
npx @agenticschema/server --graph --json <url>       # the whole graph, for programs
```

```
# en "Hiking boots, tested"
e1 Product "Alpine 3" brand=Karst offers>e2
e2 Offer price=129 priceCurrency=EUR
§2 On wet rock [14]
2.3 The sole held to 38 degrees. It slipped at 41.
2.9 Karst replaces it free within two years.
```

`e` lines come from Schema.org, `key>e2` is a relation the page declares. `§2 … [14]` is a section
and how many sentences it has. `2.9` is a quotation and its position; a jump in the numbers means
something was left out. Relations hidden in the prose are **not** extracted: that takes a model.

## Does it beat markdown?

With a question in hand, on cost: yes. On its own: no.

22 pages in four languages, 79 questions written after the format was tuned. An answer
is *kept* when its exact string is in what the reader is handed. Tokens are `o200k_base`.

| What the reader gets | Mean tokens | Answers kept | central | detail |
| --- | ---: | ---: | ---: | ---: |
| markdown, article only (Readability) | 1178 | 100% | 100% | 100% |
| graph, nothing left out | 1253 | 100% | 100% | 100% |
| graph, underlined | 324 | 54% | 62% | 46% |
| markdown cut to the same tokens | 324 | 54% | 88% | 16% |
| asked, 150: graph | 128 | 90% | 88% | 92% |
| asked, 150: markdown paragraphs + BM25, same tokens | 127 | 86% | 86% | 86% |
| asked, 150: markdown sentences + BM25, same tokens | 124 | 89% | 86% | 92% |
| asked, 150: markdown cut, same tokens | 128 | 37% | 69% | 0% |
| asked, 150: toContext (existing) | 128 | 29% | 36% | 22% |
| asked, 300: graph | 248 | 94% | 90% | 97% |
| asked, 300: markdown sentences + BM25, same tokens | 241 | 95% | 95% | 95% |
| without Schema.org: graph, asked, 150 | 128 | 91% | 90% | 92% |
| with Schema.org: graph, asked, 150 | 128 | 88% | 85% | 91% |

- **With a question, 128 tokens keep 90% of the answers** that the 1,178-token article holds. Pages
  without Schema.org do as well as pages with it (15 against 7, so that comparison is thin).
- **Markdown split into sentences and searched with BM25 does the same** (89%). The saving comes from
  choosing sentences by question, not from the graph.
- **Underlining without a question is not better than cutting the article short.** Both keep 54%, and
  the cut wins on central facts, 88% to 62%, because articles open with them. Underlining wins on
  details, 46% to 16%.
- **The syntax does matter against JSON.** The same content costs 1.38x in JSON and 1.29x in TOON.
  Against plain markdown it is a tie (1.02x), with the positions thrown in.

## How far to trust this

- It measures a ceiling. No model answered anything; whether one reads this format as well as it reads
  markdown is untested.
- The questions were written by the same hand (Claude) that wrote the format, from excerpts taken at
  the start, middle and end of longer articles. That favours openings, and so the cut.
- Round one (30 pages held out from the first ten) went badly: 44% kept underlined against 48% for the
  cut, and 65% against 88% for searched sentences at 150 tokens. A fifth of the answers were gone
  before any choice was made, because extraction threw away articles inside wrappers with names like
  `right-sidebar`. Extraction was then fixed on pages without questions, the weights fitted on those 40
  pages, and round two written from new ones. On the 40 pages it was fitted on, underlining keeps
  71%: the drop to 54% is overfitting.
- After round two a unit test found one more bug, headings lost when a single paragraph dominates.
  The table is from after that fix, which moved underlining from 52% to 54% and asking from 87% to 90%.
- Round two's pages were in the set used to check extraction, though not their questions.
- The pages are mostly articles from 2010 to 2023. Few shops, no listings or applications.

## Reproducing it

Questions are in `scripts/graph-bench/questions.txt`. The pages belong to their sites and are not
here: they are test fixtures inside `trafilatura` 1.1.0, `newspaper4k` 0.9.6.1, `htmldate` 1.3.2 (PyPI
source archives) and `unfluff` 3.2.0 (npm). Prefix each file with `tr_`, `ne_`, `ht_` or `un_`, save it
as UTF-8 in one directory, then follow the header of `scripts/graph-bench/run.mjs`.

## Related work

None of the pieces is new. [HtmlRAG](https://arxiv.org/abs/2411.02959) prunes HTML for retrieval, and
[IndexLM](https://arxiv.org/abs/2512.06641) numbers a page's blocks and has a small fine-tuned model
return the relevant numbers, which is the closest thing to this found in a short search.
