# Wiki Publication JSON Boundary

Source observation: December 5, 2026 UTC. This is a strict raw JSON boundary
for the dedicated publication client, not a renderer or server authorization.

## Integration

`src/share/wiki-publication-json.ts` exports:

```ts
export declare function parseWikiPublicationJson(text: string): unknown;
```

The client can import this function by the relative module name and replace its
final raw `JSON.parse(chunks.join(''))` call with
`parseWikiPublicationJson(chunks.join(''))`. Keep the client's UTF-8 byte limit,
generation/abort checks, closed DTO validation and immutable output handling.
The helper throws a generic `SyntaxError` without raw values; the client maps it
to its existing bilingual generic error. No fallback to ordinary `JSON.parse`
should bypass this validation.

The helper uses the declared `jsonc-parser` package name, public `visit` events,
and a separate decoded-property set for each object. Literal and Unicode-escaped
spellings of the same key are duplicates. Distinct objects may reuse keys.
Comments, trailing commas/tokens, empty input and syntax errors refuse before
materialization. Visitor errors throw immediately, stopping parser recovery.
Only after this validation does native `JSON.parse` materialize the value and
provide the final standard-JSON syntax check.

Limits remain 8 MiB plus 64 KiB of raw UTF-16 string length, eight container
levels and 4096 container/property/literal events. The existing transport still
enforces its separate UTF-8 byte limit. Normal page/check/admission objects and
50 six-field search rows fit the depth/event policy. The helper does not replace
the client's protocol shape, identity, character or result-count checks.
Values are neither normalized nor filtered.

## Exact Dependency

The manifest declares direct dependency `jsonc-parser: 3.2.1`. The pnpm 8
lockfile retains the existing cached upstream integrity:

```text
sha512-AilxAyFOAcK5wA1+LeaySVBrHsGQvUFCDWXKpZjzaL0PqW+xfBOttn8GNtWKFWqneyMZj41MWF9Kl6iPWLwgOA==
```

The existing Modeling cache supplied the original package. Its package metadata,
public declarations, scanner/parser/visitor implementation and Microsoft MIT
license were inspected. No 3.2.0 substitution, download or shared installation
occurred. Upstream package metadata and license bytes remain unchanged.

This is explicitly a locally patched 3.2.1 dependency. The repository declares
`pnpm.patchedDependencies` and the matching lockfile identity for
`patches/jsonc-parser@3.2.1.patch`:

```text
patch SHA256: 90fd6f896fb59ff8200a43b7b01905bb41250d7ad21ad1162e914e3db0ae7aa8
pnpm patch hash: nzzv73g6inn4fw4bpkbmhojhdu
```

The narrow patch changes horizontal-whitespace value construction in both
`lib/umd/impl/scanner.js` and `lib/esm/impl/scanner.js` from per-character
concatenation to one span slice after the same scan loop. It changes no grammar,
scan steps, token text, offsets, line accounting, error handling or parser API.
Every other package file, including the license and type declarations, remains
byte-identical. Original cache files were never modified.

The pnpm hash follows the locally inspected pnpm 8.15.9 algorithm, including LF
normalization, and was checked against an existing repository patch identity.
Manifest/lock validation confirmed that every unrelated value and byte remained
unchanged. This does not claim that a normal frozen installation has run.

## Current Evidence

Two original heap192 test attempts failed with explicit V8 heap OOM/exit134 and
remain private. The second diagnostic name filter did not establish isolation
of the large fixture. The exact fatal allocation is unproven. Nine explicitly
selected core checks and a strict isolated type check passed separately; they
were not relabeled as complete boundary acceptance. No heap/RSS/time cap was
raised and no original evidence was overwritten.

After the narrow patch was frozen and applied only to a new private package
copy, differential controls compared original/patched public scanner and visitor
behavior in UMD and ESM forms. All 43 small corpus cases, 1884 scanner
comparisons and 387 visitor comparisons passed. Actual token values, positions,
lengths, offsets, line/character numbers, errors, visitor paths/events and return
values were compared, including Unicode, comments and malformed/trailing input.
This establishes the tested semantic equivalence, not an upstream version change.

One corrected complete suite then passed 14/14, fail0/skip0/cancelled0, exit0,
395.123277 ms. It includes the original exact-size outer-whitespace fixture,
exact-size internal whitespace, exact-size invalid whitespace-only input,
oversize refusal and a realistic large escaped publication, plus all nine core
cases. Sampled end HWM was150080 KiB. The actual whole wrapper and patched
library executed; no JSON parser or tested method was reimplemented.

All checks were sequential under Node heap192/semi4, RSS448 MiB, a60s outer
budget,2 MiB per stream and no children. Exact PID/start/exe/exit, per-test
progress, package inventories and original failure evidence are private under
`wiki-publication-json-20261205-fa3c302b`. The differential VM module loader
emitted its explicit experimental-feature warning.

The strict no-emit check used ES2022/DOM, no ambient Node types and full library
declaration checking. It exited0 with HWM197880 KiB against an explicit private
type-resolution map. The original and patched declarations have the same SHA256
`4d82dad8d8a312706a9bc240c805088fef713bc71eaa622e55970e251b6c1a0f`.
The wrapper bytes are unchanged from that check.

## Installation And Runtime Gates

Normal `plm-web` package resolution still reports `MODULE_NOT_FOUND` for this
new direct dependency. Tests used an explicit private patched package path;
types used an explicit cache mapping. Neither is a deployed installation.
The maintained tests refuse an unpatched or differently versioned package.
After an authorized normal pnpm 8.15.9 frozen installation applies the declared
patch, the tests can use normal package resolution without the private override:

```sh
node --max-old-space-size=192 --max-semi-space-size=4 --test --test-isolation=none --test-concurrency=1 tools/tests/wiki-publication-json.test.mjs
```

No shared `node_modules`, linked package or cache was reinstalled or relinked.
No package-manager install, application build, browser/HTTP/native service,
database, model/provider or public-entry activation ran. Independent source and
dependency review, root's client integration, normal installation/build and
actual backend/browser/role/rendering workflows remain required.
All25/closed0 and the certified static frontier remain unchanged; no native,
browser, role or parent acceptance is established.
