# How each fact is told for each role (optional)

Made-up person. **Lead options** go first on the page; **Angles** say what a fact shows this reader.
A fact is named by its id from `entries/`. The shared half is `resume/kb/ROLE_GUIDES.md`.

## software_engineer

- **Lead options**: `ledgerlift.no-double-pay` (a hard correctness problem: an entry already in the portal is kept, not made twice),
  then `ledgerlift.ledger` and `ledgerlift.replays`.
- **Angles**:
  - `ledgerlift.ledger`: concurrency control: a write lock before each invoice, so 2 workers never enter the same one.
  - `tidewatch.offsets`: at-least-once delivery: an offset is saved only once its alert is stored.
  - `traillog.import`: crash safety: a hike and its last saved point go in one transaction.
  - `copperfern.depot-gates`: checks and a dry run on every pipeline before merge.

## full_stack

- **Lead options**: `tablecall.agent` (a product a person can phone), then `tablecall.calendar`.
- **Angles**:
  - `tablecall.pause`: user-facing quality: a longer pause, so a caller has time to think.
  - `tablecall.floor-plan`: a React and TypeScript page that fills in during the call.
  - `traillog.sync`: the backend half: FastAPI and PostgreSQL confirm a hike before the phone lets it go.
  - `tidewatch.levels`: WebSockets to a FastAPI dashboard.

## data_engineer

- **Lead options**: `copperfern.late-scan` (a root cause found in data that cleared the depots of blame), then
  `copperfern.scan-volume` (18M+ parcel scans a day, on time 99.5% of nights).
- **Angles**:
  - `copperfern.manifest-tests`: data contracts: Great Expectations tests on 60 governed tables.
  - `copperfern.carrier-apis`: resilient ingestion: a queue for each of 5 carrier systems.
  - `copperfern.early-finish`: the overnight batch done before managers start the day.
  - `copperfern.layers`: the platform: Bronze, Silver and Gold layers of Parquet.

## data_analyst

- **Lead options**: `copperfern.late-scan` told as analysis: 5 weeks of failed runs compared by depot, hour and error; the
  data showed a clock change, not slow depots, and the failed loads fell 31%.
- **Angles**:
  - `copperfern.route-model`: star-schema tables, so Power BI and the invoices count a parcel the same way.
  - `copperfern.early-finish`: a finished report when depot managers start the day.
  - `shelfwise.loans`: a dashboard that showed long waits, not poor reviews, kept books on the shelf.
  - `kilnlab.align`: readings lined up in time, so a cracked pot can be matched to its minute.

## market_analyst

- **Lead options**: `copperfern.late-scan` as an insight story (as in data_analyst), then `copperfern.route-model`.
- **Angles**: the same as data_analyst; say "stakeholders" only where the fact names a team.

## data_scientist

- **Lead options**: `shelfwise.forecast` (2 time series models tested on months left out), then `kilnlab.cooling` (heat through clay
  estimated from cooling curves).
- **Angles**:
  - `kilnlab.align`: feature engineering: readings at different speeds lined up in rows of 10 seconds.
  - `shelfwise.split`: evaluation design: 70/15/15 by reader, so scores come from new readers.
  - `ledgerlift.route-score`: a saved route is kept or retired on its last 50 runs.
  - `quillon.odd-pages`: anomaly detection that cut manual page checks.

## ml_engineer

- **Lead options**: `brightkelp.photos` + `brightkelp.tablet` (trained a network, then made it 55% smaller while precision held),
  then `brightkelp.predictions` (under 200ms P95 in testing).
- **Angles**:
  - `quillon.captions`: a Hugging Face model fine-tuned on 4,000 hand-labeled captions.
  - `brightkelp.model-release`: scheduled model updates (S3, Lambda, SageMaker).
  - `liftwatch.model`: door faults predicted 3 days early, on synthetic trips.

## mlops

- **Lead options**: `brightkelp.model-release` (replaced a checklist of 5+ hours before every boat trip), then `brightkelp.checks`.
- **Angles**:
  - `shelfwise.dags`: retrain and compare each month, so a weaker model is never released by accident.
  - `quillon.tag-service`: one Docker image, so every laptop gives the same tags.
  - `copperfern.depot-gates`: checks and a dry run before merge.

## ai_engineer

- **Lead options**: `ledgerlift.route-finder` (an agent finds the way once; the next run needs no model), then `ledgerlift.limits`.
- **Angles**:
  - `chefnotes.canning` and `chefnotes.quantities`: guardrails: unsafe advice and wrong sums are caught before a cook
    sees them.
  - `chefnotes.eval`: a new prompt must beat the old one on 12 recipes with known results.
  - `chefnotes.review`: built with Claude Code, every change read as a pull request (answers "AI coding tools").
  - `ledgerlift.replays`: saved portal pages, so CI makes no paid LLM call.
  - `grantdesk.sums`: the model writes, a check matches every sum to the budget file.
  - `grantdesk.gateway`: every LLM request goes through one gateway with caching and a log.
  - `shelfwise.setups`: RAG measured on questions librarians had already answered.

## fde

- **Lead options**: `ledgerlift.route-finder` (an old portal with no API, worked by an agent) when the posting is about AI and
  prototypes; `copperfern.carrier-apis` (5 carrier systems connected) or `copperfern.late-scan` when it is about
  integrations, data and debugging on site.
- **Angles**:
  - `copperfern.late-scan`: debugging with data: a clock change, not slow depots, lost the scans.
  - `tablecall.calendar`: an OAuth calendar integration with a hold on each table.
  - `ledgerlift.pause`: a person takes the browser when needed, and the agent reads the page again after.
  - `copperfern.route-model`: built with the routing and finance teams (cross-functional).
