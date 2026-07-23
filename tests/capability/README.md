# V0 formal capability tests

This directory contains executable admission evidence for V0. It verifies external primitives and
freezes supported boundaries; it does not implement product behavior.

Run the complete suite with:

```bash
pnpm test:smoke:cli
```

Runtime artifacts are written to `coverage/capability-artifacts/`. They contain only allowlisted
environment facts and boolean conclusions. Raw CLI output, credentials, session identifiers, local
paths, and synthetic sensitive samples are never written to artifacts.

The suite is intentionally a hard gate: missing CLIs, missing authentication, unsupported versions,
or failed external primitives fail the command instead of being silently skipped. Platform-specific
tests explicitly state their supported boundary in the corresponding frozen evidence file.

When the host network requires an HTTP proxy, provide its standard `HTTP_PROXY`, `HTTPS_PROXY`, and
optional `ALL_PROXY` variables to the test command. The capability child-process environment keeps
these variables but never writes their values to artifacts.

The frozen V0.1 transport boundary is provider-specific:

- Codex uses non-PTY stdin/stdout/stderr pipes with `shell:false`.
- Claude Code uses a fixed no-echo PTY wrapper. The wrapper gives Claude a stdin pipe while Claude
  stdout/stderr inherit the PTY, preventing the reproducible 8192-byte Node pipe truncation without
  placing the prompt in argv.
- Claude PTY output is a merged physical stream. Tests remove terminal control sequences and
  classify stream-json rows as protocol events and remaining text as diagnostics; original
  stdout-versus-stderr provenance is explicitly unsupported.

The final tested capability matrix is
`V0.1-cli/evidence/2026-07-23-macos-arm64.passed.json`. Earlier blocked and partial records remain as
historical evidence and are explicitly superseded by that matrix for the admitted transport.

V0.2 freezes system Git 2.49.0 on macOS 15.4.1 arm64. LFS and writable submodule projects are not
admitted; hooks remain system-Git effects and must satisfy the frozen project admission rules.

V0.3 verifies process primitives, `better-sqlite3` under Node and the packaged Electron runtime,
atomic artifact publication, ENOSPC, secret-reference containment, and the synthetic redaction
acceptance matrix. The capability command packages the desktop first so the Electron ABI probe does
not depend on a stale local `out/` directory.
