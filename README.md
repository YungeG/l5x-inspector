# l5x-inspector

Zero-dependency Node.js CLI for inspecting plain-text `.L5X` XML PLC controller exports in terminals and CI pipelines:

- **Program-Scoped `[MULTI-OTE]` Duplicate-Coil Linter**: Catches destructive `OTE` coil collisions across controller-scoped and same-program tags while isolating identically named program-local tags across separate machine cells.
- **Destructive Write vs Read Cross-Reference (`XREF`)**: Separates write instructions (`OTE`, `OTL`, `OTU`, `MOV`, `CPT`, `COP`, `FAL`, `TON`, `CTU`) from read conditions (`XIC`, `XIO`, `EQU`, `GRT`, `LIM`) across all programs and Add-On Instructions (`AOIs`).
- **ANSI / NFPA-79 Vector Ladder `<svg>` Exporter**: Renders individual Relay Ladder Logic (`RLL`) rungs (including nested parallel `[A , B]` branches, UDT member descriptions, and `Module:Slot:I/O` colon paths) into self-contained vector SVGs.

## Quick Start (`npx`, Zero Sub-Dependencies)

Run directly against the built-in brewery mashing controller sample or your own `.L5X` export (requires Node.js `>= 18`):

```bash
# 1. Audit controller inventory & check for [MULTI-OTE] duplicate-coil hazards
npx -y github:YungeG/l5x-inspector audit --sample

# 2. Audit your own .L5X file (exit code 1 in CI if duplicate OTE hazards exist)
npx -y github:YungeG/l5x-inspector audit ./plant_backup.L5X --fail-on-hazards

# 3. Trace every destructive write vs read location for a tag
npx -y github:YungeG/l5x-inspector xref ./plant_backup.L5X Pump_01_Cmd --writes-only

# 4. Export a specific Relay Ladder Logic rung to a vector SVG
npx -y github:YungeG/l5x-inspector svg --sample \
  --program MashCooler_AutoLogic \
  --routine _04_HMI \
  --rung 0 \
  --out rung0.svg
```

Example terminal output:

```text
$ npx -y github:YungeG/l5x-inspector xref --sample MashCooler_Steam --writes-only

Tag: MashCooler_Steam [Controller] (Program_AreaName) - 7 write(s), 10 read(s)
  [WRITE] OTE   MashCooler_Steam.STATUS_BIT_HMI[0].13 @ MashCooler_AutoLogic/_04_HMI Rung #9
  [WRITE] OTE   MashCooler_Steam.BIT_HMI[0].15        @ MashCooler_AutoLogic/_04_HMI Rung #10
  [WRITE] OTE   MashCooler_Steam.BIT_HMI[0].16        @ MashCooler_AutoLogic/_04_HMI Rung #11
  [WRITE] OTE   MashCooler_Steam.BIT_HMI[0].17        @ MashCooler_AutoLogic/_04_HMI Rung #12
  [WRITE] OTE   MashCooler_Steam.BIT_HMI[0].18        @ MashCooler_AutoLogic/_04_HMI Rung #13
  [WRITE] MOV   MashCooler_Steam.SP_Logic[0]          @ MashCooler_AutoLogic/_04_HMI Rung #14
  [WRITE] MUL   MashCooler_Steam.SP_Logic[2]          @ MashCooler_AutoLogic/_04_HMI Rung #15
```

## GitHub Actions CI Gate

When `.L5X` exports are tracked in Git, add a duplicate-coil check to pull requests:

```yaml
name: PLC L5X Static Lint
on: [pull_request]
jobs:
  lint-l5x:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Check for duplicate OTE coil hazards
        run: npx -y github:YungeG/l5x-inspector audit ./plc/MainLine.L5X --fail-on-hazards
```

## MCP Server Mode (Local Stdio, 100% Offline)

Run `l5x-inspector` as a local zero-dependency Model Context Protocol (MCP) server for coding or troubleshooting agents (`audit_l5x_controller`, `trace_l5x_tag_xref`, `render_l5x_rung_svg`):

```json
{
  "mcpServers": {
    "l5x-inspector": {
      "command": "npx",
      "args": ["-y", "github:YungeG/l5x-inspector", "mcp"]
    }
  }
}
```

## Scope & Format Notes

- **Supported**: Relay Ladder Logic (`RLL`) mnemonics, nested parallel branches, Controller & Program Tags, User-Defined Data Types (`UDTs`) with member descriptions, Add-On Instruction (`AOI`) ladder routines, and `1756`/`5069` hardware I/O module trees.
- **Non-RLL / Encrypted Routines**: Structured Text (`ST`), Function Block Diagram (`FBD`), Sequential Function Chart (`SFC`), and vendor AES source-protected (`EncodedData`) routines are counted in `audit` summaries without graphical ladder rendering.
- **Binary `.ACD` Containers**: This Node CLI parses plain-text `.L5X` XML files. For browser-local WebAssembly `.ACD` unpacking and interactive ladder viewing without uploading files, see [RungLens](https://runglens.dtclens.com).

## Disclaimer

Independent open-source software, not affiliated with or endorsed by any PLC hardware manufacturer. File extensions (`.L5X`, `.ACD`) and catalog codes are referenced solely for technical interoperability. Always verify control logic and safety circuits against official OEM engineering tools, physical schematics, and plant LOTO procedures before commissioning equipment.

## License

MIT
