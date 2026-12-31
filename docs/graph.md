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

## Do small models read it?

Two small models answered the same 79 questions, plus 22 questions (one per page) that the page does
not answer. Both ran on a CPU with `llama.cpp`, 4-bit, temperature 0. *Asked* means a 150-token budget.

| Model | What it was given | Prompt tokens | Right | Right when the answer was there | Citation holds the answer | Invented an answer (22) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Qwen3 1.7B | whole markdown article | 1312 | 97% | 97% | 56% | 4 |
| | graph, asked | 247 | 85% | 94% | 64% | 0 |
| | markdown sentences + BM25 | 245 | 90% | 100% | 82% | 1 |
| Gemma 3 1B | whole markdown article | 1268 | 82% | 82% | 26% | 10 |
| | graph, asked | 239 | 80% | 89% | 54% | 6 |
| | markdown sentences + BM25 | 235 | 85% | 96% | 51% | 4 |

Prompt tokens are the model's own and include the instructions. Citations are counted over right answers.

- **The graph is readable, but plain numbered sentences did slightly better** with both models: 71
  right against 67, and 67 against 63. Four questions are too few to call that a real difference, but
  nothing here favours the graph.
- **The whole article gives Qwen more right answers** (77 of 79). For Gemma it is a tie.
- **Short contexts invented less**: 0 to 1 against 4 for Qwen, 4 to 6 against 10 for Gemma.
- **Two-level ids are a weak point.** Qwen gave half an id (`12` or `2` for `2.12`) in 17 of 79
  answers, and 21% of its citations on right answers lead nowhere. With lines numbered 1, 2, 3 none did. Numbering the
  written lines that way is the obvious next change; it has not been tried.

Memory and time, one model at a time on two CPU threads, one question at a time:

| | Qwen3 1.7B | Gemma 3 1B |
| --- | ---: | ---: |
| Peak memory, 2,048-token context | 2.5 GB | 1.5 GB |
| Peak memory, 10,240-token context | 3.4 GB | 1.5 GB |
| Seconds per question, graph | 1.8 | 1.7 |
| Seconds per question, article of about 900 tokens | 6.1 | 7.4 |
| Seconds per question, longest article (about 6,200 tokens) | 73 | 50 |

Turning pages into graphs peaked at 254 MB in Node, over 236 pages. So both fit in 4 GB with short
contexts; Qwen with whole articles leaves too little for the rest of the system. This is process memory
on a larger machine, not a run on a 4 GB server, and a slower CPU will take longer.

## How far to trust this

- The first table measures a ceiling: the answer is in the text, not that a model finds it.
- The second is two models, one run each. Answers that did not match the expected string were judged by
  Claude, listed without saying which text they came from; the accepted ones are in
  `scripts/graph-bench/judged.txt`.
- Articles are cited by quote and the other two by line number, so compare those citations with care.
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

For the models, `answer.mjs` and `score.mjs` say how. The weights came from Docker Hub, `ai/qwen3:1.7b-q4_K_M`
and `ai/gemma3:1b-q4_K_M`. Memory is the peak resident size of
`llama-server -np 1 -t 2 --cache-ram 0`; without that last flag it also keeps old prompts in memory.

## Related work

None of the pieces is new. [HtmlRAG](https://arxiv.org/abs/2411.02959) prunes HTML for retrieval, and
[IndexLM](https://arxiv.org/abs/2512.06641) numbers a page's blocks and has a small fine-tuned model
return the relevant numbers, which is the closest thing to this found in a short search.
