# Related work

Surveyed on 2026-12-10 through web search, the GitHub API and each project's README. I read READMEs and, where noted, eval files, not the full source. Searches that found nothing do not prove that nothing exists.

## MCP servers for FHIR and terminology

| Project | Tools (terminology-related) | Backend | Licence | Evaluation |
|---|---|---|---|---|
| [viniciusfinger/FHIR-terminology-mcp-server](https://github.com/viniciusfinger/FHIR-terminology-mcp-server) (formerly `fhir-terminology-server-mcp-wrapper`), Python, FastMCP | `lookup_code`, `validate_code`, `validate_code_in_valueset`, `expand_valueset`, `translate_code`, `subsumes_codes` | Any FHIR terminology server; default `tx.fhir.org/r4` | Not stated in the GitHub metadata; not checked further | Unit tests and integration tests against a live server; no model evaluation |
| [pcmedsinge/fhir-mcp-suite](https://github.com/pcmedsinge/fhir-mcp-suite) (`mcp-terminology` on PyPI), Python | Unified lookup across LOINC, SNOMED CT, RxNorm, ICD-10, ValueSet expansion; sibling servers for FHIR read/search with HAPI profile validation and for clinical reasoning | `tx.fhir.org/r4` | README: Apache-2.0; GitHub API: NOASSERTION | A "golden query" suite (`evals/mcp-terminology/golden_queries.json`) that calls the tools against tx.fhir.org and checks the answers. It tests the tools, not a model with and without them |
| [faulkj/fhirhydrant](https://github.com/faulkj/fhirhydrant) (`fhirhydrant` on npm), Node.js | General FHIR resource tools plus `terminology_lookup` and `code_search` for LOINC and SNOMED CT when `FHIR_TERMINOLOGY_BASE_URL` is set | A FHIR server via SMART Backend Services, a terminology server | GitHub API: NOASSERTION | None found in the README |
| [the-momentum/fhir-mcp-server](https://github.com/the-momentum/fhir-mcp-server), Python | CRUD tools per resource type, document search over Pinecone, `get_loinc_codes` | A FHIR server (e.g. Medplum), LOINC API, Pinecone | MIT | None found in the README |
| [wso2/fhir-mcp-server](https://github.com/wso2/fhir-mcp-server), Python | Generic FHIR `search`, `read`, `create`, `update`, `delete`, capabilities; no terminology tools | Any FHIR server with OAuth2 | Apache-2.0 | None found in the README |
| [sidneybissoli/medical-terminologies-mcp](https://github.com/sidneybissoli/medical-terminologies-mcp) (`medical-terminologies-mcp` on npm), Node.js | 37 tools over ICD-11, ICF, LOINC, RxNorm, MeSH, ATC, SNOMED CT (via Snowstorm), Brazilian CID-10, WHO ICD-10→ICD-11 tables | Public terminology APIs; bundled CID-10 | MIT | None found in the README |
| [politpatrick/icf-icd-mcp](https://github.com/politpatrick/icf-icd-mcp), Node.js, German | **ICD-10-GM 2026** (`icd_search`, `icd_get_code`, `icd_check_code` with Diagnosesicherheit and side, `icd_relations`, `icd_compare`), ICF, Begutachtungsinstrument (Pflegegrad), VersMedV | Bundled BfArM data, runs locally | None declared in the GitHub metadata | Unit tests (18 per a PR); no model evaluation found |

## Papers on tools against invented codes

- *Large Language Models as Medical Codes Selectors: a benchmark using the International Classification of Primary Care* ([arXiv 2507.14681](https://arxiv.org/abs/2507.14681)) reports that adding the results of a coding search engine brought code hallucination close to zero for most models. Read at abstract level only.
- *Hybrid-Code v2* ([arXiv 2512.23743](https://arxiv.org/abs/2512.23743)) checks proposed ICD-10 codes against a knowledge base of valid codes, which rules out invalid codes by construction. Abstract level only.
- Born et al., ClinicalNLP 2026 ([ACL Anthology](https://aclanthology.org/2026.clinicalnlp-1.41/)), profile hallucinated codes in entity linking to medical ontologies. Abstract level only.

So neither the tool set nor the idea of measuring with and without tools is new.

## What this project adds

- **Wiring to one German stack.** The tools call [fhir-terminology-service](https://github.com/yasssssssserrr/fhir-terminology-service) (ICD-10-GM, LOINC, the local-lab-to-LOINC ConceptMap) and, if reuse stays clean, the § 21 KHEntgG rules of [kodier-check](https://github.com/yasssssssserrr/kodier-check). Every answer cites the code system URL and version or the rule id and its source.
- **OPS and § 21 KHEntgG plausibility rules over MCP.** The searches on 2026-12-10 found no MCP server for OPS or for § 21 data checks. icf-icd-mcp already covers ICD-10-GM 2026 itself.
- **A small evaluation on German clinical snippets**, model without tools against the same model with these tools, which scores separately: codes that are malformed, codes that do not exist in ICD-10-GM 2026, and real codes that are merely outside the service's sample. None of the servers above publishes such a comparison; fhir-mcp-suite's evaluation tests the tools themselves.

Not claimed: being the first FHIR terminology MCP server, the first German one, or the first with/without-tools measurement.
