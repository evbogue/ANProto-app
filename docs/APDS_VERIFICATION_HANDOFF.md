# ANProto App acceptance for shared APDS verification

Status: ready for implementation and testing. The APDS work order owns the
verifier and poll changes. This handoff covers their effect on ANProto App.
Use the existing app reader and fixtures unless the candidate change exposes
a specific compatibility gap.

Start with `RECORD_VERIFICATION_WORK_ORDER.md` in APDS commit
`eba350903ea6a56591fea1e13ba94daad9f11e03`. Coordinate the exact candidate
revision with the APDS implementation owner before testing.

## Reproduce against the baseline and candidate

From the ANProto App checkout, use a sibling APDS checkout or substitute its
absolute path. Install APDS dependencies with `npm ci` there. Record both
checkouts' exact commits and Node/Deno versions alongside the results.

```sh
npm --prefix shared ci
npm --prefix anproto-app ci
npm --prefix shared exec playwright install chromium
npm --prefix anproto-app run build
npm --prefix shared run test:server
node --input-type=module -e "import('./anproto-app/scripts/peer-sync-conformance.mjs').then(m => m.runConformance())"
node anproto-app/scripts/test-record-sync-browser.mjs ../apds
node anproto-app/scripts/measure-sync.mjs ../apds 200 5
node anproto-app/scripts/measure-sync.mjs ../apds 2000 5
```

Use disposable local relay data and test identities. The measurement script
covers the ANProto App archive path. Its timings and byte counts complement
the APDS work order's separate CLI feed-poll measurements.

## Acceptance

- [ ] Verify a historical signed record and a CLI-signed record through app
  ingress and browser display. Compare exact signature, content, and ID
  after restart or reload. Check a tampered body and a mismatched ID.
- [ ] Verify the existing browser cases: empty and warm readers, an unchanged
  poll, switching relays with differently ordered inventories, one new post,
  and an offline reload. Check generation reset and a signature whose body
  arrives later if the APDS change affects those paths.
- [ ] Verify that an unknown predecessor remains unresolved until the correct
  record is available and that retries do not duplicate existing feed entries.
  Keep author order and sync cursor order distinct.
- [ ] Report cold catch-up, idle warm poll, and incremental catch-up metrics.
  Record pages, bytes, verification attempts, elapsed time, and any retries
  or failures. Attribute a claimed improvement to the measured path.
- [ ] Attach the APDS candidate commit, the app commit, and exact commands to
  the handoff. Document any browser/runtime differences, flaky fixtures,
  or remaining performance limits. Keep production rollout separate.

See the [site feed sync runbook](RUNTIME_OPERATIONS.md#site-feed-sync) for the
reader modes and browser acceptance instructions.
