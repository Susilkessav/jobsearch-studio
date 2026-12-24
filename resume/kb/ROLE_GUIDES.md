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
- **Evidence**: Preserve employment type and dates: an internship or co-op is not a permanent
  job; volunteer work says it is volunteer; personal and course projects do not become paid production employment.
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
- **Avoid**: what reads wrong for this role, or isn't true.

Your own facts can have a place here too, in `data/kb/ROLE_ANGLES.md` (optional; the sample's is
`tests/fixtures/kb/ROLE_ANGLES.md`), under the same headings. **Lead options** can open the lead entry; **Angles** tell a
fact for this reader, using only what its `how` and `why` say.

Sources: term counts in about 500 software, data and AI postings, Bloomberry's FDE posting analysis,
Jobscan's title-match finding, Resume Genius and TopResume surveys on AI-sounding resumes.

## software_engineer

- **Reader**: an engineer or recruiter checking for real engineering: design decisions, correctness, tests,
  code review. Asked for most: debugging (40%), code review (31%), CI/CD (26%), distributed systems (21%).
- **Their words**: design and build, backend services, code reviews, version control, CI/CD pipelines, data
  structures, distributed systems, production systems, problem solving.
- **Proof**: tests and test files, tables and indexes, services, failure modes handled, latency (P95), coverage.
- **Avoid**: "production" for any project (T-08); a tool list as a bullet.

## full_stack

- **Reader**: an engineer checking you can ship a user-facing feature end to end: UI, API, data, deploy.
- **Their words**: web applications, user interfaces, backend services, end to end, closely
  with product, internal tools.
- **Proof**: live deployments, endpoints, tests, real-time latency, turn-taking timings.
- **Avoid**: claiming users or traffic a project fact doesn't record.

## data_engineer

- **Reader**: a data engineering manager checking reliability, scale and data quality ownership. Asked for most:
  data pipelines (65%), data quality (52%), data warehouse (52%), data modeling (48%).
- **Their words**: build and maintain, data pipelines, production data, data platforms, data quality, data models,
  data workflows, cloud data warehouse, data needs, SQL and Python.
- **Proof**: records/day, pipelines, source systems, tables, SLA, failure rate, runtime.
- **Avoid**: any skill you listed as never used; warehouse tools that only a project used, told as work for an employer.

## data_analyst

- **Reader**: an analytics manager checking you turn data into a decision a business person acts on, with clean SQL.
  Asked for most: SQL (75%), data visualization (64%), Power BI (46%), Tableau (36%).
- **Their words**: identify trends, turn data into, business needs, stakeholders, data analysis, business
  intelligence, deliver results, data quality.
- **Proof**: what the finding changed (failure rate, time saved), tables modeled, freshness, records analyzed.
- **Avoid**: "built dashboards" when the work only fed them; "statistics" or "A/B testing"
  (known gaps).

## market_analyst

- **Reader**: a marketing or product analytics lead checking you can size a question, pull the data in SQL and
  explain the answer to non-technical people. Often asks for Excel, experimentation, surveys.
- **Their words**: insights, stakeholders, business questions, trends, recommendations, data-driven decisions,
  reporting.
- **Proof**: what the analysis changed, the data's size, reporting freshness.
- **Avoid**: any market, survey, campaign or customer-segment claim; no sample fact holds one.

## data_scientist

- **Reader**: a data science lead checking statistical thinking: baselines, held-out evaluation, the right error
  metric, and explaining results. Asked for most: statistics (77%), A/B testing (55%), time series (45%).
- **Their words**: statistical methods, statistical modeling, data analysis, machine learning, technical and
  non-technical audiences, forecasting, feature engineering.
- **Proof**: error metric (MAE), split sizes, number of models compared, data resolution (1 Hz), confidence bounds.
- **Avoid**: "statistics" and "A/B testing" as skill words (known gaps); "production" for any project.

## ml_engineer

- **Reader**: an ML engineer checking you can train, evaluate and ship a model, and know serving and its limits.
  Asked for most: PyTorch (47%), TensorFlow (43%), model serving (43%), data pipelines (40%).
- **Their words**: machine learning models, model training, deep learning, ML frameworks, data pipelines, model
  serving, inference.
- **Proof**: precision, latency (P95), model size, labeled examples, accuracy gain, release time saved.
- **Avoid**: "production" for a pilot or a test.

## mlops

- **Reader**: a platform engineer checking repeatable training-to-serving: CI/CD, containers, monitoring, rollback.
- **Their words**: ML platform, model deployment, pipelines, CI/CD, infrastructure, monitoring, reliability.
- **Proof**: hours saved per release, deploy time, coverage, DAGs, latency.
- **Avoid**: Kubernetes in a bullet (SKILLS only).

## ai_engineer

- **Reader**: an applied AI lead checking you've built LLM systems that are grounded, evaluated and safe, not demos.
  Asked for most: agents (60%), LLMs (53%), monitoring (28%), LLM evaluation (21%), RAG (19%); 29% mention AI coding
  tools.
- **Their words**: production systems, evaluation frameworks, retrieval-augmented generation, guardrails, AI agents,
  business problems, take ownership, coding tools.
- **Proof**: tests, eval analyzers, corpus size, capability versions, guarded failure modes, model calls saved.
- **Avoid**: "production" for projects; MCP (known gap).

## fde

- **Reader**: an FDE lead checking you can take a messy customer problem, integrate with their systems, ship it
  end to end and explain it to non-technical people. Python in ~66% of FDE postings; cross-functional in nearly
  all.
- **Their words**: end-to-end execution, business problems, technical solutions, custom applications, integrations,
  technical and non-technical, data integration, debugging.
- **Proof**: source systems integrated, workflows automated, failure rate, time to fix, records.
- **Avoid**: "customer" or "client" unless the fact says so; "consulting".
