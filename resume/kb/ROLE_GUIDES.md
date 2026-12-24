# Role guides: how each role's resume reads

One section per profile in `role_profiles.json` (`## <key>`). The generator gives the job's section to the model with
the posting when it rewords bullets (Balanced and Aggressive). RULES.md still wins: every word comes from a fact
(T-05..T-07), and nothing in a guide is a fact. A guide changes **which true thing leads and in whose words**, never
what is true.

Shared guidance. These lines reach every writing prompt and hiring-manager review:

- **Evidence**: Use compressed STAR (Situation, Task, Action, Result) for every role and project: name the recorded
  problem or goal and operating context, show your specific action and technical method, then the verified result.
  Combine Situation and Task into a short clause; lead with Action or Result when clearer. Do not print STAR labels
  or four separate sentences. Make the engineering difficulty and relevance to the JD clear through concrete facts.
- **Evidence**: If the record has no measured Result, use a supported qualitative outcome or delivered capability.
  If it records only a goal, describe it as a purpose, never an achieved result. Prefer a more complete relevant fact
  when available; never fill a missing STAR element with an invented task, baseline, outcome or contribution.
- **Evidence**: For every role and project, lead with the strongest relevant accomplishment: the concrete artifact
  or problem, your recorded contribution, a meaningful technical decision, and verified scale, result or purpose.
  Prefer substantial engineering evidence over a list of tools, minor implementation steps or a stronger-sounding verb.
- **Evidence**: A specific qualitative result is valid when no measured result is recorded. Never invent a percentage,
  baseline, user count, business impact, sole authorship or leadership to make a point impressive. Preserve personal,
  course, volunteer, pilot and test settings. Describe AI-assisted work at the contribution level the facts support.
- **Evidence**: Match the posting's required responsibilities before preferred tools. Choose the closest proven
  artifact, your own contribution, its operating setting, and its result. A keyword match alone does not prove fit.
  When a posting accepts alternatives, supported Flask may satisfy Flask-or-Django; it never proves Django itself.
- **Evidence**: Preserve employment type and dates: Copperfern is a co-op followed by an internship extension;
  Mapleroot is volunteer open source; personal and course projects do not become paid production employment.
  Read a posting's own definition of professional experience, graduation window and start date separately.
- **Evidence**: Preserve each metric's meaning, denominator and test setting: precision is not accuracy, P95 is not
  average latency, and a pilot result is not production performance. State a baseline only when the fact provides it.
- **Evidence**: Market research and learning targets are not candidate facts. Never claim a
  missing tool, infer one framework from another, or transfer a tool from a different work item's facts.

Each section has:

- **Reader**: who screens it and what they look for in the first pass.
- **Their words**: phrases from postings for this role. Use one only where the bullet's fact does that
  thing.
- **Proof**: the units a number should be in.
- **Lead options**: facts that can open the lead entry. A pool, not a rule: the generator leads with whichever
  entry (Copperfern or a project) proves more of the posting's top terms, and the posting's words pick among these.
- **Angles**: the same fact told for this reader. Every angle is already in that fact's `how`/`why`.
- **Avoid**: what reads wrong for this role, or isn't true.

The fact ids below belong to the made-up sample person (`tests/fixtures/kb`). A line about a fact you don't have is
never used. Sources: term counts in about 500 software, data and AI postings, Bloomberry's FDE posting analysis,
Jobscan's title-match finding, Resume Genius and TopResume surveys on AI-sounding resumes.

## software_engineer

- **Reader**: an engineer or recruiter checking for real engineering: design decisions, correctness, tests,
  code review. Asked for most: debugging (40%), code review (31%), CI/CD (26%), distributed systems (21%).
- **Their words**: design and build, backend services, code reviews, version control, CI/CD pipelines, data
  structures, distributed systems, production systems, problem solving.
- **Proof**: tests and test files, tables and indexes, services, failure modes handled, latency (P95), coverage.
- **Lead options**: `ledgerlift.no-double-pay` (a hard correctness problem: an entry already in the portal is kept, not made twice),
  then `ledgerlift.ledger` and `ledgerlift.replays`.
- **Angles**:
  - `ledgerlift.ledger`: concurrency control: a write lock before each invoice, so 2 workers never enter the same one.
  - `tidewatch.offsets`: at-least-once delivery: an offset is saved only once its alert is stored.
  - `traillog.import`: crash safety: a hike and its last saved point go in one transaction.
  - `copperfern.depot-gates`: checks and a dry run on every pipeline before merge.
- **Avoid**: "production" for any project (T-08); a tool list as a bullet.

## full_stack

- **Reader**: an engineer checking you can ship a user-facing feature end to end: UI, API, data, deploy.
- **Their words**: web applications, user interfaces, backend services, end to end, closely
  with product, internal tools.
- **Proof**: live deployments, endpoints, tests, real-time latency, turn-taking timings.
- **Lead options**: `tablecall.agent` (a product a person can phone), then `tablecall.calendar`.
- **Angles**:
  - `tablecall.pause`: user-facing quality: a longer pause, so a caller has time to think.
  - `tablecall.floor-plan`: a React and TypeScript page that fills in during the call.
  - `traillog.sync`: the backend half: FastAPI and PostgreSQL confirm a hike before the phone lets it go.
  - `tidewatch.levels`: WebSockets to a FastAPI dashboard.
- **Avoid**: claiming users or traffic a project fact doesn't record.

## data_engineer

- **Reader**: a data engineering manager checking reliability, scale and data quality ownership. Asked for most:
  data pipelines (65%), data quality (52%), data warehouse (52%), data modeling (48%).
- **Their words**: build and maintain, data pipelines, production data, data platforms, data quality, data models,
  data workflows, cloud data warehouse, data needs, SQL and Python.
- **Proof**: records/day, pipelines, source systems, tables, SLA, failure rate, runtime.
- **Lead options**: `copperfern.late-scan` (a root cause found in data that cleared the depots of blame), then
  `copperfern.scan-volume` (18M+ parcel scans a day, on time 99.5% of nights).
- **Angles**:
  - `copperfern.manifest-tests`: data contracts: Great Expectations tests on 60 governed tables.
  - `copperfern.carrier-apis`: resilient ingestion: a queue for each of 5 carrier systems.
  - `copperfern.early-finish`: the overnight batch done before managers start the day.
  - `copperfern.layers`: the platform: Bronze, Silver and Gold layers of Parquet.
- **Avoid**: any known gap in `skill_dict.js`; warehouse tools that only a project used, told as Copperfern work.

## data_analyst

- **Reader**: an analytics manager checking you turn data into a decision a business person acts on, with clean SQL.
  Asked for most: SQL (75%), data visualization (64%), Power BI (46%), Tableau (36%).
- **Their words**: identify trends, turn data into, business needs, stakeholders, data analysis, business
  intelligence, deliver results, data quality.
- **Proof**: what the finding changed (failure rate, time saved), tables modeled, freshness, records analyzed.
- **Lead options**: `copperfern.late-scan` told as analysis: 5 weeks of failed runs compared by depot, hour and error; the
  data showed a clock change, not slow depots, and the failed loads fell 31%.
- **Angles**:
  - `copperfern.route-model`: star-schema tables, so Power BI and the invoices count a parcel the same way.
  - `copperfern.early-finish`: a finished report when depot managers start the day.
  - `shelfwise.loans`: a dashboard that showed long waits, not poor reviews, kept books on the shelf.
  - `kilnlab.align`: readings lined up in time, so a cracked pot can be matched to its minute.
- **Avoid**: "built dashboards" for Copperfern (its facts feed dashboards, they don't build them); "statistics" or "A/B testing"
  (known gaps).

## market_analyst

- **Reader**: a marketing or product analytics lead checking you can size a question, pull the data in SQL and
  explain the answer to non-technical people. Often asks for Excel, experimentation, surveys.
- **Their words**: insights, stakeholders, business questions, trends, recommendations, data-driven decisions,
  reporting.
- **Proof**: what the analysis changed, the data's size, reporting freshness.
- **Lead options**: `copperfern.late-scan` as an insight story (as in data_analyst), then `copperfern.route-model`.
- **Angles**: the same as data_analyst; say "stakeholders" only where the fact names a team.
- **Avoid**: any market, survey, campaign or customer-segment claim; no sample fact holds one.

## data_scientist

- **Reader**: a data science lead checking statistical thinking: baselines, held-out evaluation, the right error
  metric, and explaining results. Asked for most: statistics (77%), A/B testing (55%), time series (45%).
- **Their words**: statistical methods, statistical modeling, data analysis, machine learning, technical and
  non-technical audiences, forecasting, feature engineering.
- **Proof**: error metric (MAE), split sizes, number of models compared, data resolution (1 Hz), confidence bounds.
- **Lead options**: `shelfwise.forecast` (2 time series models tested on months left out), then `kilnlab.cooling` (heat through clay
  estimated from cooling curves).
- **Angles**:
  - `kilnlab.align`: feature engineering: readings at different speeds lined up in rows of 10 seconds.
  - `shelfwise.split`: evaluation design: 70/15/15 by reader, so scores come from new readers.
  - `ledgerlift.route-score`: a saved route is kept or retired on its last 50 runs.
  - `quillon.odd-pages`: anomaly detection that cut manual page checks.
- **Avoid**: "statistics" and "A/B testing" as skill words (known gaps); "production" for any project.

## ml_engineer

- **Reader**: an ML engineer checking you can train, evaluate and ship a model, and know serving and its limits.
  Asked for most: PyTorch (47%), TensorFlow (43%), model serving (43%), data pipelines (40%).
- **Their words**: machine learning models, model training, deep learning, ML frameworks, data pipelines, model
  serving, inference.
- **Proof**: precision, latency (P95), model size, labeled examples, accuracy gain, release time saved.
- **Lead options**: `brightkelp.photos` + `brightkelp.tablet` (trained a network, then made it 55% smaller while precision held),
  then `brightkelp.predictions` (under 200ms P95 in testing).
- **Angles**:
  - `quillon.captions`: a Hugging Face model fine-tuned on 4,000 hand-labeled captions.
  - `brightkelp.model-release`: scheduled model updates (S3, Lambda, SageMaker).
  - `liftwatch.model`: door faults predicted 3 days early, on synthetic trips.
- **Avoid**: "production" for Brightkelp (pilot testing, T-08).

## mlops

- **Reader**: a platform engineer checking repeatable training-to-serving: CI/CD, containers, monitoring, rollback.
- **Their words**: ML platform, model deployment, pipelines, CI/CD, infrastructure, monitoring, reliability.
- **Proof**: hours saved per release, deploy time, coverage, DAGs, latency.
- **Lead options**: `brightkelp.model-release` (replaced a checklist of 5+ hours before every boat trip), then `brightkelp.checks`.
- **Angles**:
  - `shelfwise.dags`: retrain and compare each month, so a weaker model is never released by accident.
  - `quillon.tag-service`: one Docker image, so every laptop gives the same tags.
  - `copperfern.depot-gates`: checks and a dry run before merge.
- **Avoid**: Kubernetes in a bullet (SKILLS only).

## ai_engineer

- **Reader**: an applied AI lead checking you've built LLM systems that are grounded, evaluated and safe, not demos.
  Asked for most: agents (60%), LLMs (53%), monitoring (28%), LLM evaluation (21%), RAG (19%); 29% mention AI coding
  tools.
- **Their words**: production systems, evaluation frameworks, retrieval-augmented generation, guardrails, AI agents,
  business problems, take ownership, coding tools.
- **Proof**: tests, eval analyzers, corpus size, capability versions, guarded failure modes, model calls saved.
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
- **Avoid**: "production" for projects; MCP (known gap).

## fde

- **Reader**: an FDE lead checking you can take a messy customer problem, integrate with their systems, ship it
  end to end and explain it to non-technical people. Python in ~66% of FDE postings; cross-functional in nearly
  all.
- **Their words**: end-to-end execution, business problems, technical solutions, custom applications, integrations,
  technical and non-technical, data integration, debugging.
- **Proof**: source systems integrated, workflows automated, failure rate, time to fix, records.
- **Lead options**: `ledgerlift.route-finder` (an old portal with no API, worked by an agent) when the posting is about AI and
  prototypes; `copperfern.carrier-apis` (5 carrier systems connected) or `copperfern.late-scan` when it is about
  integrations, data and debugging on site.
- **Angles**:
  - `copperfern.late-scan`: debugging with data: a clock change, not slow depots, lost the scans.
  - `tablecall.calendar`: an OAuth calendar integration with a hold on each table.
  - `ledgerlift.pause`: a person takes the browser when needed, and the agent reads the page again after.
  - `copperfern.route-model`: built with the routing and finance teams (cross-functional).
- **Avoid**: "customer" or "client" unless the fact says so; "consulting".
