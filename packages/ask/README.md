# ask (prototype)

Ask a question. It searches the web, reads the pages, picks the sentences that matter, and a small
model running on your own server answers from those alone. Under the answer you get the sentences it
came from, copied word for word by code, with their links.

```
$ agenticschema-ask "Con chi Rollo ha firmato il trattato di Saint-Clair-sur-Epte?"
Il Ducato di Normandia, che iniziò nel 911 come feudo, fu istituito dal trattato di Saint-Clair-sur-Epte
tra il re Carlo III di Francia occidentale e il famoso sovrano vichingo Rollo.

[1] "Il Ducato di Normandia, che iniziò nel 911 come feudo, fu istituito dal trattato di …"
    Normanni
    https://…
```

Not published to npm. Nothing here is trained: the knowledge is in the pages, the model only reads.

## Run it on a 4 GB server

```bash
cd packages/ask/deploy
docker compose up -d llm searxng     # the first start downloads the 1.3 GB model
docker compose run --rm ask "Chi ha progettato la Mole Antonelliana?"
```

Search goes through [SearXNG](https://docs.searxng.org), which runs there too and needs no key. Search
engines often refuse servers, and then it finds nothing; the error names the engines that refused. The
alternative is the [Brave Search API](https://api-dashboard.search.brave.com/documentation/pricing):
$5 per 1,000 searches, with $5 of credit a month (December 2026). Set `BRAVE_API_KEY`.

## How it works

1. **Search** returns five pages. They are fetched directly, except private addresses.
2. **Read.** Readability finds the article, it becomes markdown, and the markdown becomes sentences.
   What the page declares in Schema.org becomes one more line.
3. **Select.** BM25 over all the sentences of all the pages, 1,200 characters in total.
4. **Answer.** The model sees numbered lines and returns an answer and the line numbers.
5. **Check.** The answer is withheld, and only the sentences are shown, when:
   - it cites a line that does not exist;
   - it has a number that is in none of the chosen sentences;
   - the model, shown only the cited sentences and asked whether they contain an answer, says no.

## What was measured

100 questions not used while building it, with Qwen3.5 2B (4-bit). 50 are Italian, over 48 long
encyclopedia articles; 50 are in English, German, French and Spanish, over 268 saved web pages. Each
question got five pages. For 60 the right one was among them, and for 40 the answer was not there.

| | Italian | Other languages | All |
| --- | ---: | ---: | ---: |
| The answer is in the chosen sentences | 25/30 | 27/30 | 52/60 |
| Answered, right | 20/30 | 26/30 | 46/60 |
| Answered, wrong | 4/30 | 2/30 | 6/60 |
| Withheld, or said not found | 6/30 | 2/30 | 8/60 |
| Answered although the answer was not there | 2/20 | 1/20 | 3/40 |

- **The second look is what holds invention down.** On the questions used to build it, the model alone
  answered 11 of 28 it could not know. The check would have stopped 9 of the 11, and 2 of 36 right answers.
- **Memory:** 2.0 GB for the model, about 100 MB for SearXNG when idle, 130 MB for the program.
- **Time:** 17 seconds for the model on two CPU threads (9 to 21, eight questions, in a container limited
  to 2 CPUs and 2.5 GB), plus search and download. Choosing the sentences takes about 20 ms.
- **Smaller or older models did worse.** Qwen3.5 0.8B got 27 of 48 Italian development questions and
  mixed up who did what. Qwen3 1.7B was about as accurate as the 2B, cited the wrong sentence more often,
  and used 2.3 GB.

### How far to trust this

- **Live search has not been tried.** The machine this was built on cannot reach search engines or most
  sites. The test search always returned the right page among five, except where it was withheld on
  purpose. Real results will be worse, by as much as the search engine misses.
- An answer is right if it holds the expected text. Claude read the ones that did not, and accepted two.
- The Italian questions are [SQuAD-it](https://github.com/crux82/squad-it), translated by machine and
  sometimes barely Italian.
- The answer often stays close to the wording of the source. It is a paraphrase in name more than in fact.
- The check asks the same model that wrote the answer. It catches most inventions, not all, so read the
  sentences: those are always real.

`scripts/ask-bench/run.mjs` runs the same test on your own pages and questions.
