# Notice

- `src/vendor/kodier-check/` (`rules.ts`, `catalog.ts`, `sec21.ts`, `csv.ts`) is copied unchanged from [kodier-check](https://github.com/yasssssssserrr/kodier-check) at commit `f9ef9f1`, MIT licence, © Yasser Ibourk. Each file names its origin in its first lines. To update, copy the files from a newer commit and change the commit in the headers and in `check-case.ts`.
- No terminology content is included. `check_case` reads the ICD-10-GM 2026 and OPS 2026 catalogue from a folder you supply (`KODIER_CHECK_DATA`); the catalogue is BfArM's and is subject to [BfArM's download terms](https://www.bfarm.de/DE/Kodiersysteme/Services/Downloads/_node.html). The test fixture in `test/fixtures/catalogue/` holds seven code entries with placeholder titles.
- LOINC codes in `eval/cases.json` and the tests are identifiers only. LOINC is © Regenstrief Institute, Inc.; see [loinc.org/license](https://loinc.org/license/).
