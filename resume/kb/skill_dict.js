/*
 * skill_dict.js — single source of truth for skill matching.
 *
 * Used by ats_audit.js (scoring a resume against one JD) and jd_keyword_report.js
 * (mining the whole JD corpus for demand). Keeping one dictionary means "what the
 * audit checks" and "what JDs actually ask for" can never drift apart.
 *
 * Each entry maps a canonical term -> accepted surface forms. A document "has" the
 * skill if ANY alias appears. Alias matching rules:
 *   "foo bar" (contains a space) -> substring match
 *   "foo*"    (trailing star)      -> word-start match, may continue (plurals, -ing, -ion)
 *   "foo"     (plain)              -> WHOLE-WORD match only
 * The whole-word default matters: without it "excel" matches "operational excellence"
 * and "java" matches "javascript". Alias groupings mirror RESUME_RULES.md ->
 * "Skill Matching & Equivalence Engine", which is the authoritative prose version.
 */

const SKILL_DICT = {
  // languages
  python: ["python"],
  sql: ["sql"],
  "pl/sql": ["pl/sql", "plsql"],
  java: ["java"],
  javascript: ["javascript"],
  typescript: ["typescript"],
  r: ["r programming", " r,", " r "],
  bash: ["bash", "shell scripting"],
  scala: ["scala"],
  go: ["golang"],
  "c++": ["c++"],
  "c#": ["c#"],
  rust: ["rust"],
  // added from the stored postings (each in 8+ postings, or in your facts); ambiguous words left out
  kotlin: ["kotlin"],
  ruby: ["ruby", "ruby on rails"],
  swift: ["swiftui"], // "Swift" itself is matched only capitalized (CASED): "swift" is also an ordinary word
  ".net": [".net", "dotnet", "asp.net"],
  // data engineering
  spark: ["spark", "pyspark", "spark sql"],
  airflow: ["airflow", "apache airflow"],
  etl: ["etl", "elt", "extract transform load", "extract-transform-load"],
  "data pipeline": ["data pipeline", "data pipelines", "pipeline development"],
  dbt: ["dbt"],
  // added each named in 20+ of 4,397 stored postings; words that are also ordinary ones (Ray, Temporal) left out
  dagster: ["dagster"], prefect: ["prefect"], fivetran: ["fivetran"], clickhouse: ["clickhouse"],
  // Their own terms, not spellings of vector database or data governance: a resume writes the posting's spelling, so an
  // alias could put a tool you never used on the page.
  weaviate: ["weaviate"], "unity catalog": ["unity catalog"],
  databricks: ["databricks"],
  "data lake": ["data lake", "data lakes", "lakehouse"],
  synapse: ["synapse"],
  fabric: ["microsoft fabric"],
  "delta lake": ["delta lake", "lakehouse", "medallion"],
  iceberg: ["iceberg", "hudi"],
  hadoop: ["hadoop", "hive", "hdfs"],
  kafka: ["kafka", "redpanda", "event streaming", "event-driven", "pubsub", "kinesis"],
  "spark streaming": ["spark streaming", "structured streaming"],
  streaming: ["streaming", "real-time data", "realtime data", "real time data"],
  flink: ["flink", "beam", "dataflow"],
  parquet: ["parquet", "avro", "orc"],
  "data quality": ["data quality", "data validation", "data integrity", "great expectations"],
  "data governance": ["data governance", "governance", "lineage", "data catalog", "metadata management"],
  "data modeling": ["data modeling", "dimensional modeling", "star schema", "star-schema", "schema design", "data model"],
  "query optimization": ["query optimization", "query tuning", "performance tuning", "indexing"],
  "data warehouse": ["data warehouse", "data warehousing", "warehouse*"],
  "data integration": ["data integration"],
  "batch processing": ["batch processing", "batch job"],
  // databases
  postgresql: ["postgresql", "postgres"],
  mysql: ["mysql"],
  "sql server": ["sql server", "ms sql", "mssql", "ssms", "t-sql"],
  // split out: "ssis" used to alias SQL Server, so a resume
  // saying "SQL Server" silently counted as SSIS coverage. SSIS/SSAS/ADF/Stream Analytics
  // are separate products with no pool backing; tracked below and listed in KNOWN_GAPS.
  ssis: ["ssis", "sql server integration services"],
  ssas: ["ssas", "sql server analysis services"],
  "azure data factory": ["azure data factory", "data factory"],
  "stream analytics": ["stream analytics"],
  oltp: ["oltp", "online transaction processing"],
  olap: ["olap", "online analytical processing"],
  oracle: ["oracle"],
  snowflake: ["snowflake"],
  redshift: ["redshift"],
  bigquery: ["bigquery"],
  "sap hana": ["sap hana", "hana"],
  mongodb: ["mongodb", "mongo"],
  redis: ["redis"],
  elasticsearch: ["elasticsearch", "elastic search", "opensearch"],
  cassandra: ["cassandra", "dynamodb"],
  nosql: ["nosql"],
  rdbms: ["rdbms", "relational database", "sqlite"],
  trino: ["trino", "presto"],
  "vector database": ["vector database", "vector store", "chromadb", "vector search", "semantic search", "pinecone", "faiss"],
  // cloud / devops
  aws: ["aws", "amazon web services"],
  "aws glue": ["aws glue", "amazon glue"],
  iam: ["iam", "identity and access management"],
  ecs: ["ecs", "fargate"],
  helm: ["helm"],
  ansible: ["ansible"],
  serverless: ["serverless"],
  azure: ["azure", "microsoft azure"],
  gcp: ["gcp", "google cloud"],
  s3: ["s3"],
  lambda: ["lambda"],
  sagemaker: ["sagemaker"],
  bedrock: ["bedrock"], "vertex ai": ["vertex ai"],
  docker: ["docker", "container*", "containerization", "dockeriz*"],
  kubernetes: ["kubernetes", "k8s"],
  terraform: ["terraform", "infrastructure as code"],
  gitops: ["gitops", "argo cd", "argocd", "flux"],
  playwright: ["playwright"],
  "ci/cd": ["ci/cd", "cicd", "continuous integration", "continuous deployment", "github actions", "jenkins", "gitlab ci"],
  git: ["git", "github", "gitlab", "version control"],
  monitoring: ["monitoring", "observability", "alerting", "datadog", "prometheus", "grafana", "splunk"],
  // Postings ask for these (Anysphere); none is in your facts, so they show as not yours instead of as monitoring.
  observability: ["observability"], grafana: ["grafana"], prometheus: ["prometheus"], datadog: ["datadog"], opentelemetry: ["opentelemetry"],
  linux: ["linux", "unix"],
  // ml / ai
  "machine learning": ["machine learning", "ml models", "predictive model"],
  tensorflow: ["tensorflow", "keras"],
  pytorch: ["pytorch"],
  "scikit-learn": ["scikit-learn", "sklearn"],
  pandas: ["pandas"],
  numpy: ["numpy"],
  jax: ["jax"],
  cuda: ["cuda"],
  "reinforcement learning": ["reinforcement learning", "rlhf"],
  multimodal: ["multimodal", "multi-modal", "vision-language"],
  "hugging face": ["hugging face", "huggingface"],
  streamlit: ["streamlit"],
  xgboost: ["xgboost", "gradient boosting", "random forest"],
  mlflow: ["mlflow", "weights & biases", "experiment tracking"],
  "model serving": ["model serving", "model deployment", "inference", "model hosting"],
  mlops: ["mlops"],
  vllm: ["vllm"],
  "computer vision": ["computer vision", "image classification", "cnn", "opencv"],
  nlp: ["nlp", "natural language processing"],
  "anomaly detection": ["anomaly detection", "outlier detection"],
  "feature engineering": ["feature engineering", "feature store"],
  "time series": ["time series", "time-series", "forecasting"],
  onnx: ["onnx", "quantization", "tensorrt"],
  "fine-tuning": ["fine-tuning", "fine tuning", "lora", "peft", "transfer learning"],
  "deep learning": ["deep learning", "neural network", "transformer*"],
  "recommendation systems": ["recommendation system", "recommender*", "ranking model"],
  // llm / genai
  llm: ["llm", "large language model", "generative ai", "genai", "foundation model"],
  rag: ["rag", "retrieval-augmented", "retrieval augmented"],
  langchain: ["langchain", "llamaindex", "langgraph"],
  openai: ["openai", "gpt-4", "gpt-4o"],
  // Their own terms: as aliases of openai, work done with Claude was listed as "OpenAI".
  claude: ["claude", "anthropic"],
  gemini: ["gemini"],
  embeddings: ["embedding*", "sentence transformer"],
  "prompt engineering": ["prompt engineering", "prompting"],
  agents: ["agentic", "ai agent", "agent orchestration", "multi-agent", "tool use"],
  crewai: ["crewai"], autogen: ["autogen"],
  mcp: ["model context protocol", "mcp server"],
  "llm evaluation": ["llm evaluation", "eval harness", "evals", "ragas", "model evaluation", "benchmarking"],
  // Your own terms (shelfwise.loans and tidewatch.levels built dashboards; chefnotes.eval is an evaluation
  // harness). Evaluation work by its phrases only: "evaluate vendors" or "performance evaluation" isn't it.
  evaluation: ["evaluation harness", "evaluation framework", "evaluation pipeline", "evaluation metric", "evaluation suite", "offline evaluation", "model evaluation"],
  dashboards: ["dashboard*"],
  guardrails: ["guardrail*", "hallucination*", "groundedness", "moderation", "responsible ai", "ai safety"],
  "llm observability": ["langfuse", "llm observability", "llm monitoring", "tracing"],
  // backend / web
  fastapi: ["fastapi"],
  flask: ["flask"],
  django: ["django"],
  "rest api": ["rest api", "rest apis", "restful", "api development"],
  graphql: ["graphql"],
  spring: ["spring boot", "spring framework", "and spring", "java/spring"],
  grpc: ["grpc"],
  microservices: ["microservice*"],
  websockets: ["websocket*"],
  react: ["react"],
  "html/css": ["html/css", "html", "html5", "css", "css3"],
  angular: ["angular", "angularjs"],
  vue: ["vue", "vue.js", "vuejs", "nuxt"],
  "next.js": ["next.js", "nextjs"],
  "node.js": ["node.js", "nodejs"],
  "full stack": ["full-stack", "full stack", "fullstack"],
  jwt: ["jwt"],
  oauth: ["oauth", "sso", "saml", "oidc", "openid connect", "okta"],
  rbac: ["rbac", "role-based access", "access control"],
  "distributed systems": ["distributed system", "fault-tolerant", "fault tolerant", "high availability"],
  "system design": ["system design", "architecture design", "scalable architecture", "design patterns"],
  caching: ["caching", "cache"],
  "message queue": ["message queue", "rabbitmq", "sqs", "celery"],
  // testing / practice
  pytest: ["pytest"],
  selenium: ["selenium"],
  "unit testing": ["unit test"],
  "integration testing": ["integration test"],
  "end-to-end testing": ["end-to-end test", "e2e test"],
  "test coverage": ["test coverage", "code coverage"],
  "test automation": ["test automation", "automated testing"],
  debugging: ["debugging", "troubleshoot*", "root cause"],
  agile: ["agile", "scrum", "sprint*", "kanban"],
  "code review": ["code review", "pull request", "peer review"],
  "cross-functional": ["cross-functional", "cross functional", "stakeholder*", "collaborat*", "cross-disciplinary"],
  documentation: ["documentation", "technical writing"],
  sdlc: ["sdlc", "software development lifecycle"],
  "on-call": ["on-call", "on call", "incident response", "production support", "operational excellence"],
  // analytics / bi
  "power bi": ["power bi", "powerbi"],
  tableau: ["tableau"],
  looker: ["looker", "qlik"],
  excel: ["microsoft excel", "ms excel", "advanced excel", "excel skills", "spreadsheet*"],
  "data analysis": ["data analysis", "data analytics"],
  "data visualization": ["data visualization", "dashboard*", "reporting dashboard*", "bi reporting", "data reporting"],
  "a/b testing": ["a/b test", "ab testing", "experimentation", "causal inference", "hypothesis test"],
  statistics: ["statistic*", "regression analysis", "probability", "bayesian"],
  // domain / compliance
  security: ["security", "siem", "threat*", "vulnerability", "encryption"],
  compliance: ["compliance", "hipaa", "gdpr", "sox", "regulated", "pii", "audit*"],
  healthcare: ["healthcare", "clinical", "medical device", "patient", "pharma"],
  fintech: ["fintech", "payment*", "trading", "banking", "fraud"],
};

/*
 * KNOWN_GAPS — no truthful backing anywhere in the pools. These must NEVER appear
 * on the resume in any section or wording. ats_audit.js excludes them from the job-fit
 * denominator so the score measures only what can honestly be fixed.
 */
const KNOWN_GAPS = new Set([
  "spring",
  "spark streaming",
  "ssis",
  "ssas",
  "azure data factory",
  "stream analytics",
  "a/b testing",
  "statistics",
  "scala",
  "c++",
  "c#",
  "rust",
  "redshift",
  "looker",
  "cassandra",
  "grpc",
  "recommendation systems",
  "message queue",
  "mcp",
]);

/*
 * ADJACENT_ONLY — user-confirmed real exposure, listable in SKILLS, but NOT backed by
 * any bullet. Never write these into a WORK EXPERIENCE or PROJECTS bullet, and never
 * claim depth on them in an interview-facing artifact.
 */
const ADJACENT_ONLY = new Set([
  "snowflake",
  "dbt",
  "kubernetes",
  "terraform",
  "hadoop",
  "oracle",
  "pl/sql",
  "power bi",
  "tableau",
  "excel",
  // confirmed by the person: hands-on, SKILLS-level only
  "go",
  "flink",
  "iceberg",
]);

/*
 * IMPLIES — "never rely on implication": using X truthfully means the JD's word for Y is
 * also true. resume_lint.js lets a bullet name any term implied by its fact's skills, so a
 * JD keyword can be added to a bullet without a new claim.
 */
const IMPLIES = {
  typescript: ["javascript"], react: ["javascript"], "next.js": ["react", "javascript"],
  synapse: ["azure", "data warehouse"], databricks: ["spark"], fabric: ["azure"],
  sagemaker: ["aws", "model serving"], bedrock: ["aws", "llm"], "vertex ai": ["gcp", "machine learning"], vllm: ["llm", "model serving"], crewai: ["agents", "llm"], autogen: ["agents", "llm"], s3: ["aws"], lambda: ["aws"], ecs: ["aws", "docker"], helm: ["kubernetes"],
  "hugging face": ["machine learning"], pandas: ["python", "data analysis"], numpy: ["python"],
  airflow: ["data pipeline", "etl", "batch processing"], dagster: ["data pipeline"], prefect: ["data pipeline"], fivetran: ["data integration", "etl"], selenium: ["test automation"], "ci/cd": ["git", "test automation"],
  fastapi: ["rest api", "python"], flask: ["rest api", "python"], pytest: ["python", "test automation"],
  "sql server": ["sql", "rdbms"], postgresql: ["sql", "rdbms"], rdbms: ["sql"], "sap hana": ["rdbms", "sql"],
  "data modeling": ["data warehouse", "sql"], "power bi": ["data visualization"], tableau: ["data visualization"],
  kafka: ["streaming"], langchain: ["llm"], rag: ["llm"], openai: ["llm"], claude: ["llm"], gemini: ["llm"],
  tensorflow: ["deep learning", "machine learning"], "computer vision": ["deep learning", "machine learning"],
  "anomaly detection": ["machine learning"], "fine-tuning": ["machine learning"], "time series": ["data analysis"],
};
const withImplied = (skills) => new Set([...skills, ...skills.flatMap((s) => IMPLIES[s] || [])]);

// Alias matching (see header comment). Shared by resume_lint.js, keyword_gap.js, jd_fit.js.
function hasTerm(haystack, alias) {
  if (alias.includes(" ")) return haystack.includes(alias);
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (alias.endsWith("*")) return new RegExp(`(^|[^a-z0-9+#/.])${esc(alias.slice(0, -1))}`).test(haystack);
  return new RegExp(`(^|[^a-z0-9+#/.])${esc(alias)}([^a-z0-9+#/.]|$)`).test(haystack);
}

// Names that are also ordinary words: found only capitalized in the middle of a sentence ("alongside Node, Python,
// or Go"), never at a sentence start ("Go above and beyond") or in a compound ("Go-to-market", "Nodes").
const CASED = { swift: /(^|[a-z,;/(]\s*)\bSwift\b(?![-'’])/m, go: /[a-z,;/(]\s*\bGo\b(?![-'’]|\s+(to|ahead|above|beyond)\b)/, "node.js": /[a-z,;/(]\s*\bNode\b(?![-'’])/ };

// A word that is a claim only in some phrasings: "feeding Power BI dashboards" says the work fed someone's dashboards,
// not that you built one (copperfern.route-model). The term counts only if it is still there without them.
// A FastAPI dashboard is a web page, not charts of data, and "tracing each number" is a verb, not LLM tracing (
// both made T-05 reject the approved bullets that say so).
const NOT_A_CLAIM = {
  dashboards: /\b(?:feed(?:s|ing)?|power(?:s|ing)?|into)\s+(?:[a-z0-9.+#-]+\s+){0,2}dashboards?\b/g,
  "data visualization": /\bfastapi dashboards?\b/g,
  "llm observability": /\btracing (?:each|every)\b/g,
};

function skillsIn(text) {
  const lower = ` ${text.toLowerCase().replace(/\.(?=\s|$)/g, " ").replace(/\s+/g, " ")} `;
  const found = new Set();
  for (const [canonical, aliases] of Object.entries(SKILL_DICT)) {
    if (aliases.some((a) => hasTerm(lower, a))) found.add(canonical);
  }
  for (const [canonical, re] of Object.entries(CASED)) if (re.test(text)) found.add(canonical);
  for (const [t, re] of Object.entries(NOT_A_CLAIM)) if (found.has(t) && !SKILL_DICT[t].some((a) => hasTerm(lower.replace(re, " "), a))) found.delete(t);
  return found;
}

module.exports = { SKILL_DICT, KNOWN_GAPS, ADJACENT_ONLY, IMPLIES, withImplied, hasTerm, skillsIn };
