# Parser sandbox

Optional Bun scripts for inspecting the shared parser against sample definitions.
Run these commands from `parser/sand`:

```bash
bun install --frozen-lockfile
bun run parse xmls/brep-area-Wire.xml /tmp/brep-area.json
bun run parse --visuals xmls/brep-area-Wire.xml /tmp/brep-area-visuals.json
bun run batch
bun run batch-visuals
```

Without an output path, the single-file command writes `<name>_optimized.json`
next to its input. Batch commands do the same for every matching XML file and
overwrite earlier output. Generated JSON is for inspection, not a separate
schema specification.

## Fixtures and generated output

| Path                     | Kind      | Tracked | Notes                                        |
| ------------------------ | --------- | ------- | -------------------------------------------- |
| `xmls/*.xml`             | Fixture   | Yes     | Inputs; app and Convex tests read these      |
| `**/*_optimized.json`    | Generated | No      | Recreate with `bun run batch` (git-ignored)  |
| `xmls/test_flatten.json` | Kept      | Yes     | Hand-kept sample; not written by the scripts |
| `brep-area-Wire_1.xml`   | Kept      | Yes     | Default input of `bun run parse`             |
| `Other reference JSON`   | Kept      | Yes     | Older reference snapshots                    |

Nothing in the app, Convex or parser tests reads `**/*_optimized.json`; the
tests parse the XML directly. Regenerate the JSON locally when you want to look
at current parser output, and diff two runs rather than a committed copy.
Use `bun run batch-visuals` when you also need component bounds and pivots.

Dependency audits for this folder (`bun audit`, `bun outdated`) are described in
[the audit notes](../../docs/audit.md).

For current fields and integration guidance, see [the parser notes](../README.md).
