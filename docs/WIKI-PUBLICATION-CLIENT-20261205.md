# Wiki Publication Client

Source observation: December 5, 2026. This is a frontend protocol implementation,
not anonymous sharing acceptance or an activated public application.

## Requirements

The knowledge sharing workflow must separate drafts from published content and
enforce password, expiry, revocation and subset authority on every server read.
The maintained workspace knowledge guide defines the full browser and role
acceptance scope. Client validation adds a closed rendering input boundary; it
does not provide server authorization.

## Implementation

`src/share/wiki-publication-client.ts` implements the four dedicated Stage A
methods: check, admission, one published page and scoped search. It accepts an
explicit, same-origin service path ending in `/wiki_public`. No default or
fallback points at the common PLM API. The exact deployed gateway path still
needs verification before integration.

Requests omit browser credentials, prevent redirects, disable caching and omit
referrers. Only page/search requests carry the short-lived capability header.
The capability remains private in the client closure; admission returns remaining
seconds. There is no localStorage, cookie, URL, shared authentication client or
automatic retry. Passwords are serialized only into the bounded admission body.

Re-admission, denial, invalid response, transport failure, expiry and closing the
client clear the grant. A generation boundary aborts outstanding requests and
rejects late responses even if a fetch implementation ignores abort. A cancelled
individual request does not revoke a still-valid grant. The ten-second request
timer aborts the transport; actual browser abort and network behavior remain
unverified.

Responses require HTTP 200, JSON and `Cache-Control: no-store`. Body reading is
streamed and capped at 8 MiB plus 64 KiB; UTF-8 decoding is strict. Closed
six-property publication objects accept only native IDs, nullable visible parent,
published name/body and one of `MD`, `HTML`, `EXCEL`. Draft/password/attachment
fields, wrong page/space identity, duplicate search IDs, mixed spaces and
oversized results are rejected. Text is preserved, including supplemental-plane
characters, combining marks, quotes, backslashes and newlines.

The client returns immutable data; it does not render HTML, Markdown or Excel.
Safe rendering and attachment authorization remain required integration work.
All client failure codes have Chinese and English messages that do not reflect
server error bodies.

## Initial Evidence

The initial TypeScript module was transpiled and executed by
`tools/tests/wiki-publication-client.test.mjs`; tests use controlled Fetch
responses and streams without service access. Eighteen tests passed, no failures,
skips or cancellations. They exercise the four methods, request restrictions,
Unicode, closed fields, mutable caller configuration, scope and size limits,
expiry, re-admission/denial races, abort, stream cancellation and bilingual
messages.

Command from `plm-web`:

```sh
node --max-old-space-size=192 --max-semi-space-size=4 --test --test-isolation=none --test-concurrency=1 tools/tests/wiki-publication-client.test.mjs
```

Final observed duration: 252.25267 ms; `/usr/bin/time` maximum RSS:
165440 KiB, exit 0. The original pre-review 18-test run is retained separately.
Raw logs are private under the workspace evidence label
`wiki-publication-client-20261205-s0O2Wf`.

The one maintained module also passes a strict, no-emit TypeScript check with
ES2022/DOM and the installed Node types, with library checking skipped.
Maximum RSS: 185868 KiB, exit 0. This does not type check the complete application
or third-party declarations.

```sh
node --max-old-space-size=192 --max-semi-space-size=4 node_modules/typescript/bin/tsc --strict --noEmit --skipLibCheck --lib ES2022,DOM --target ES2022 --module ESNext --moduleResolution node --types node src/share/wiki-publication-client.ts
```

Neither command builds the application or exercises a browser, actual HTTP,
real role, database or deployment.

## Review Corrections

Independent review found two generation races beyond the initial 18 checks.
A response's asynchronous cancellation could finish after a new admission and
revoke that new grant. A public method could also resume after its internal
request completed and invalidate a newer admission during the promise handoff.

Three new regression tests fail against the original source: both delayed
denial/media cancellation cases lose the new grant, and an actual public
promise handoff cancels the latest admission. The original source and failed
results are retained separately.

Current source checks the originating generation before any failure handling,
decoding or grant access after asynchronous work. Invalidating a session detaches
its pending controllers before aborting them. The corrected complete suite
passes 21/21, no skips/failures/cancellations, 329.839601 ms, exit 0, maximum
RSS 196968 KiB. The handoff regression covers all four public methods across
33 microtask schedules each; those offsets are controlled Node observations,
not browser scheduling guarantees.

Evidence label: `wiki-publication-client-fixes-20261205-KBfiMq`.
The previous single-module type check belongs to the initial source; a new
check follows the complete response-parser integration.

The same review found that native JSON.parse collapses duplicate member names,
including escaped identity spellings, before object validation. That finding is
addressed by the integration below; the 21-test result above predates it.

## Strict Parser Integration

The completed body now goes through `parseWikiPublicationJson` before the
existing generation, capability and closed DTO guards. The helper uses the
public visitor from the declared, locally patched `jsonc-parser@3.2.1`;
its separate document records the patch, provenance and boundary evidence.
There is no permissive parsing fallback and the response limit remains
8 MiB plus 64 KiB.

One new raw-wire regression fails on the previous client, which accepts the
first duplicate-check response. After integration, the complete client suite
passes 23/23 with zero failures, skips or cancellations, 387.267609 ms, exit 0.
Its nine ambiguous responses cover check/admission/page/search members,
including escaped identity names. Each must refuse the response and leave
no usable grant. A separate positive test preserves unique escaped names,
Unicode values and distinct search objects.

Tests execute the whole current client and wrapper with the actual patched
public library, not a parser stub. They use explicit private package resolution
because ordinary frontend resolution still reports MODULE_NOT_FOUND.
The private path is supplied through `WIKI_PUBLICATION_JSONC_ROOT`; loaders
refuse an unpatched scanner or another package version. No normal install,
shared dependency relink or application build ran.

The two current modules also pass a strict no-emit TypeScript check with
ES2022/DOM, no ambient types and library checking enabled. Its private config
maps the declared dependency to the matching private package declarations.
Client tests use heap192/semi4, observed HWM201456 KiB; type checking uses the
same heap limits, observed HWM207956 KiB. Both exit 0 with no observed child
process or resource/input-drift violation. Evidence remains private under
`wiki-client-integration-r64-20261205`, including the intentional old-client
failure. These are module checks, not a standard dependency installation,
complete application type check or browser run.

The parser's two original heap192 failures remain failures. Its later narrow
whitespace patch and independent 14-test result do not retroactively replace
them.

Combined corrected-source independent review found no new issue in F1/F2/F3
or the complete source contract. Its report SHA is
`4834a802f5b1b3cb597b7ba6f33b7a8fd539c3c2a6ad44e0ea30591dc7195c96`.
Before commit, the static import moved to the file header and excess EOF
whitespace was removed. Exact reconstruction reproduces the reviewed source
hash; no function body changed. The final complete rerun passes23/23,
393.576509ms,HWM204516KiB,exit0, and strict two-module typing again exits0,
HWM191896KiB. Both final process identities are independently absent, with
no observed child/resource/input-drift violation.

## Remaining Work

Application TypeScript checking and a source build are still required.
Backend Stage A source compatibility findings are corrected,
but its native tests and actual database/settings behavior remain unverified.
The public app entry, actual gateway routing,
safe three-format viewer, search navigation, reload/deep-link behavior and
bilingual desktop/mobile rendering remain unimplemented or unaccepted.

No existing frontend entry, generated model, live model bind, shared service,
nginx/provider configuration, Docker resource or runtime bytes were changed by
this addition. No signing key or account was provisioned. The 25 parent
acceptance statuses remain unchanged.
