# Mission delivery package

A mission produces many task artifacts. The delivery package turns them into
one coherent folder instead of a flat pile of randomly-prefixed downloads.

## What the user sees

- **Mission overview → DELIVERY PACKAGE**: status (ready / partial / empty),
  unique file count, tasks with files, agents, code files, entry point and run
  hints.
- **Warnings** when a system-development mission has no code/entry point, when
  completed tasks have no files, or when a path has multiple versions.
- **Agent contributions**: which agent delivered which files/tasks.
- **Download project**: `GET /missions/<id>/delivery.zip`, including a generated
  `DELIVERY.md` and `MANIFEST.json`.

## Assembly rules

1. Normalize artifact names: backslashes → `/`, strip a leading `files/`, reject
   empty/`.`/`..` segments.
2. Secret-like names (`.env`, `providers.json`, `bridge-state.json`,
   `missions.json`, `id_rsa`, credentials) are skipped.
3. Boss-uploaded requirements go under `source/`; the generated workflow
   contract goes under `workflow/`.
4. For duplicate paths, prefer a substantial version (≥ 200 bytes) over a tiny
   placeholder, then the newest version. Conflicts are reported in
   `DELIVERY.md` / `MANIFEST.json`.
5. The package includes all selected files, `DELIVERY.md`, `MANIFEST.json`, and a
   generated `README.md` only when the agents did not deliver one.
6. Run hints are detected from `package.json`, `server.py`, `app.py`,
   `src/index.js`, `index.html`, `requirements.txt` and `Dockerfile`. They are
   hints, not a claim that the generated project has been executed.

## API

- Detail response: `mission.delivery` with `status`, counts, entrypoints,
  runHints, agents, files, duplicates, skipped and warnings.
- `GET /missions/<id>/delivery.zip` streams the assembled package. Browser
  downloads append `?session=` via `AO.withSession` because a plain `<a href>`
  cannot send the browser-session header.
- The older `/missions/<id>/deliverables.zip` remains for compatibility.

## Tests

```bash
python3 -m unittest tests.test_delivery -v
```

`tests/test_delivery.py` covers path normalization, newest/substantial duplicate
selection, secret skipping, boss/system folders, empty missions, manifest and
zip output.

## Honest limits

- Assembly does **not** execute generated code or repair missing files.
- It does not merge different files into a package manifest / build system that
  the agents did not produce.
- A `partial` status means the package is visible but not a complete runnable
  system; the UI must not call it “ready”.
