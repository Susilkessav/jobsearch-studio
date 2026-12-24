/*
 * employer_tiers.js — the targeting layer for pre-application triage.
 *
 * Encodes the Employer Targeting Doctrine (RULES.md -> "Employer Targeting
 * Doctrine"). The premise: four filters kill an application in sequence —
 *   1. sponsorship (automated, pre-human)   3. volume (~250 applicants/req)
 *   2. experience band (most reqs want 2-6) 4. domain match
 * — and the only sane way to rank targets is to ask which filters an employer
 * DOESN'T have. That inverts the usual prestige ordering, which is why this file
 * exists as data rather than as a judgment call made per application.
 *
 * Consumed by jd_fit.js. Kept separate so the rosters can be extended without
 * touching triage logic.
 */

// ---------------------------------------------------------------------------
// TIER 1 — cap-exempt research and academic health.
// No H-1B lottery, year-round filing, a fraction of the applicant volume, and
// they specifically value regulated-data experience. Highest structural odds.
// ---------------------------------------------------------------------------
const T1_NAMED = [
  // Texas
  "ut austin", "university of texas", "texas advanced computing", "tacc",
  "oden institute", "dell medical", "ut southwestern", "md anderson",
  "baylor college of medicine", "ut health", "southwest research institute",
  "swri", "texas biomedical", "texas a&m", "texas a and m", "tamu",
  "houston methodist", "texas children's hospital",
  // Boston / Northeast (dense in this category)
  "mass general brigham", "massachusetts general", "brigham and women",
  "broad institute", "dana-farber", "dana farber", "boston children's",
  "mit lincoln laboratory", "lincoln laboratory", "draper laboratory",
  "charles stark draper", "examplestate university", "harvard medical",
  "beth israel deaconess", "tufts medical", "whitehead institute",
  "jackson laboratory", "cold spring harbor",
  // National labs and large nonprofit research
  "national laboratory", "national lab", "sandia", "los alamos",
  "oak ridge", "argonne", "lawrence livermore", "brookhaven",
  "mitre", "rand corporation", "battelle", "sri international",
  "mayo clinic", "cleveland clinic", "st. jude", "fred hutchinson",
  "scripps research", "salk institute",
];

// Generic institution signals. Weaker than a named match but still cap-exempt.
const T1_SIGNALS = [
  "university", "college", "nonprofit", "non-profit", "not-for-profit",
  "research institute", "research institution", "medical center",
  "teaching hospital", "academic medical", "school of medicine",
  "school of public health", "research foundation", "institute of technology",
  "federally funded research", "ffrdc", "cancer center", "children's hospital",
];

/*
 * Tier 1 roles are rarely titled "Data Engineer" — this is the single most common
 * reason a qualified candidate never sees the posting. These titles ARE the search
 * query, and a JD carrying one is a Tier 1 tell even when the employer name is not
 * on the roster above.
 */
const T1_TITLE_VOCAB = [
  "research data engineer", "research software engineer", "research computing",
  "scientific software", "bioinformatics engineer", "bioinformatics",
  "computational biology", "data systems analyst", "scientific data manager",
  "research computing specialist", "clinical data engineer",
  "research data analyst", "research scientist programmer", "hpc engineer",
  "scientific data engineer", "informatics engineer", "data curator",
];

// ---------------------------------------------------------------------------
// TIER 2 — regulated-industry data engineering. Fewer applicants per opening, and they
// value people who have worked with validated systems.
// ---------------------------------------------------------------------------
const T2_NAMED = [
  // medical device and diagnostics
  "abbott", "medtronic", "baxter", "stryker", "becton dickinson",
  "boston scientific", "siemens healthineers", "danaher", "cepheid",
  "thermo fisher", "hologic", "edwards lifesciences", "resmed",
  "intuitive surgical", "zimmer biomet", "philips healthcare", "ge healthcare",
  "smith & nephew", "teleflex", "dexcom", "insulet", "masimo",
  // pharma with data platform teams
  "pfizer", "merck", "johnson & johnson", "janssen", "astrazeneca", "novartis",
  "bristol myers", "bristol-myers", "eli lilly", "amgen", "gilead", "sanofi",
  "glaxosmithkline", "moderna", "regeneron", "biogen", "takeda", "vertex pharma",
  "novo nordisk", "boehringer",
  // CROs and clinical data
  "ppd", "icon plc", "labcorp", "parexel", "syneos", "iqvia", "charles river",
  "medpace", "fortrea", "veeva",
  // payer / provider tech that files consistently
  "unitedhealth", "optum", "cvs health", "elevance", "cigna", "humana",
];

/*
 * Regulated-domain signals. A JD carrying these is Tier 2 regardless of employer
 * name, where showing regulated experience outranks a tool list. Deliberately excludes ambiguous acronyms: "GCP" is Google Cloud
 * far more often than Good Clinical Practice, and "CSV" is comma-separated values.
 */
const T2_SIGNALS = [
  "gxp", "21 cfr part 11", "cfr part 11", "part 11", "cgmp", "good manufacturing",
  "design control", "quality management system", "iso 13485", "iso13485",
  "computer system validation", "computerized system validation",
  "validation protocol", "iq/oq/pq", "installation qualification",
  "manufacturing execution system", "lims", "electronic lab notebook",
  "clinical trial", "clinical data management", "cdisc", "sdtm", "adam dataset",
  "pharmacovigilance", "regulatory submission", "medical device", "fda-regulated",
  "fda regulated", "batch record", "deviation management",
  // "quality systems" removed: too generic outside pharma/device context —
  // false-positived General Motors' AV data-labeling "quality systems" (data-quality
  // tooling, not FDA Quality System Regulation) into Tier 2. "quality management
  // system" above stays; it is the actual QMS/ISO 13485 term.
  "hl7", "fhir", "ehr data", "emr data", "claims data", "hipaa",
  "pharmaceutical", "pharma", "biotech", "biotechnology", "life sciences",
  "drug discovery", "biopharma", "in vitro diagnostics", "patient safety",
];

// Programs inside Tier 2 that require US person status — filter these out early
// rather than discovering them in round two.
const T2_US_PERSON_TELLS = [
  "us person", "u.s. person", "usa citizenship", "government program",
  "federal contract", "defense program",
];

// ---------------------------------------------------------------------------
// TIER 3 — mid-size and enterprise data teams. Real req volume, more noise.
// ---------------------------------------------------------------------------
const T3_NAMED = [
  "charles schwab", "general motors", "yeti", "ping identity",
  "dell technologies", "usaa", "h-e-b", "heb", "indeed", "q2 holdings",
  "bazaarvoice", "cbre", "vista equity", "visa inc", "at&t", "american airlines",
  "southwest airlines", "toyota north america", "capital one", "fidelity",
  "state farm", "liberty mutual", "john deere", "caterpillar", "3m",
  "honeywell", "emerson", "rockwell automation", "cummins", "whirlpool",
  // added: large established
  // entertainment/gaming publishers — big enough for real req volume, not a
  // FAANG-style cloud/software employer, so Tier 3 not Tier 4.
  "electronic arts", "activision blizzard", "take-two interactive", "ubisoft",
  "warner bros games", "epic games",
  // added: grid protection / industrial electronics manufacturer.
  "schweitzer engineering", "schweitzer engineering laboratories",
];

// ---------------------------------------------------------------------------
// TIER 4 — big tech. Largest sponsors by volume, worst per-attempt odds.
// Worth applications, not worth the majority of the week.
// ---------------------------------------------------------------------------
const T4_NAMED = [
  "amazon", "google", "meta", "microsoft", "apple", "netflix", "uber", "lyft",
  "airbnb", "stripe", "openai", "anthropic", "nvidia", "tesla", "salesforce",
  "adobe", "linkedin", "snap inc", "pinterest", "doordash", "instacart",
  "coinbase", "databricks inc", "snowflake computing", "palantir technologies",
  "jane street", "citadel", "two sigma", "jpmorgan", "goldman sachs",
  "hudson river trading", "de shaw",
];

// ---------------------------------------------------------------------------
// DEPRIORITIZE — structurally bad bets regardless of how the posting reads.
// ---------------------------------------------------------------------------

/*
 * IT services / consulting body shops. They sponsor at enormous volume, but two
 * things kill it: a work-permit third-party placement restriction (the employer
 * must supervise the training at its own site, which client placement breaks),
 * and Level I wage filings that give the worst possible odds under the weighted
 * lottery. High sponsorship volume is NOT the same as good odds.
 */
const BODY_SHOPS = [
  "tata consultancy", "tcs", "infosys", "cognizant", "wipro", "tech mahindra",
  "hcl technologies", "hcltech", "ltimindtree", "l&t infotech", "mphasis",
  "mindtree", "virtusa", "syntel", "birlasoft", "zensar", "ust global",
  "cybage", "persistent systems", "happiest minds", "iGate", "hexaware",
  "collabera", "artech", "apex systems", "insight global", "teksystems",
  "randstad", "kforce", "robert half", "diverse lynx", "sunrise systems",
  "mastech", "vdart", "compunnel", "photon infotech",
];

// Staffing / contract-shop phrasing. "Our client is" is the classic tell.
const CONTRACT_SHOP_TELLS = [
  "corp to corp", "corp-to-corp", "c2c", "w2 only", "1099 contract",
  "third party candidates", "third-party candidates", "no third party",
  "our client is", "our client, a", "our client seeks", "our direct client",
  "implementation partner", "staffing", "staff augmentation",
  "must be local", "locals only", "face to face interview",
  "in-person interview required", "in person interview is mandatory",
];

// Semiconductor employers: the Austin volume is overwhelmingly hardware, process,
// equipment and test engineering, not data engineering.
const SEMICONDUCTOR = [
  "nxp", "samsung austin", "applied materials", "texas instruments",
  "intel corporation", "micron", "globalfoundries", "infineon", "amd",
  "lam research", "kla corporation", "asml", "onsemi", "skyworks", "qorvo",
];
const HARDWARE_ROLE_TELLS = [
  "process engineer", "equipment engineer", "test engineer", "yield engineer",
  "device engineer", "failure analysis", "fab", "wafer", "lithography",
  "packaging engineer", "product engineer", "reliability engineer",
  "verilog", "vhdl", "rtl design", "physical design", "dft", "asic", "soc design",
];

// Entry-level SIEM / detection engineering: entry-level pay sits at a Level I wage,
// structurally the worst place to be under weighted selection.
const DETECTION_ROLE_TELLS = [
  "detection engineer", "siem engineer", "soc analyst",
  "security operations center", "threat detection engineer",
  "incident response analyst", "security analyst",
];

module.exports = {
  T1_NAMED, T1_SIGNALS, T1_TITLE_VOCAB,
  T2_NAMED, T2_SIGNALS, T2_US_PERSON_TELLS,
  T3_NAMED, T4_NAMED,
  BODY_SHOPS, CONTRACT_SHOP_TELLS,
  SEMICONDUCTOR, HARDWARE_ROLE_TELLS, DETECTION_ROLE_TELLS,
};
