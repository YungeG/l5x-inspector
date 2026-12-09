# l5x-inspector — `.L5X` PLC Static Analyzer, Destructive Write XREF & ANSI SVG Schematic CLI

Zero-dependency Node.js CLI for inspecting plain-text `.L5X` XML PLC controller exports in terminals and CI pipelines:

- **Program-Scoped `[MULTI-OTE]` Duplicate-Coil Linter**: Catches destructive `OTE` coil collisions across controller-scoped and same-program tags while isolating identically named program-local tags across separate machine cells.
- **Destructive Write vs Read Cross-Reference (`XREF`)**: Separates write instructions (`OTE`, `OTL`, `OTU`, `MOV`, `CPT`, `COP`, `FAL`, `TON`, `CTU`) from read conditions (`XIC`, `XIO`, `EQU`, `GRT`, `LIM`) across all programs and Add-On Instructions (`AOIs`).
- **ANSI / NFPA-79 Vector Ladder `<svg>` Exporter**: Renders individual Relay Ladder Logic (`RLL`) rungs—including nested parallel `[A , B]` branches, UDT member descriptions, and `Module:Slot:I/O` colon paths—into self-contained vector SVGs.

> **Need to open binary `.ACD` archives without an OEM IDE license?**
> Use the companion WebAssembly workbench **[RungLens (`https://runglens.dtclens.com`)](https://runglens.dtclens.com)** — unpacks binary `.ACD` and `.L5X` files **100% locally inside browser RAM (`0` bytes uploaded)** on Windows, macOS, and Linux:
> - [Open `.ACD` Offline in Browser](https://runglens.dtclens.com/open-acd-file)
> - [Extract `.ACD` to `.L5X` XML Locally](https://runglens.dtclens.com/acd-to-l5x)
> - [Print Searchable Vector PDF Schematic Binders](https://runglens.dtclens.com/acd-to-pdf)
> - [Interactive `.L5X` Tag XREF Viewer](https://runglens.dtclens.com/l5x-viewer)
> - [2-File Graphical PLC Revision Diff](https://runglens.dtclens.com/plc-revision-diff)

---

## Quick Start (`npx`, Zero Sub-Dependencies)

Run directly against the built-in brewery mashing controller sample or your own `.L5X` export (requires Node.js `>= 18`):

```bash
# 1. Audit controller inventory & check for [MULTI-OTE] duplicate-coil hazards
npx -y github:YungeG/l5x-inspector audit --sample

# 2. Audit your own .L5X file (exit code 1 in CI if duplicate OTE hazards exist)
npx -y github:YungeG/l5x-inspector audit ./plant_backup.L5X --fail-on-hazards

# 3. Trace every destructive write vs read location for a tag
npx -y github:YungeG/l5x-inspector xref ./plant_backup.L5X Pump_01_Cmd

# 4. Export a specific Relay Ladder Logic rung to a crisp vector SVG
npx -y github:YungeG/l5x-inspector svg --sample \
  --program MashCooler_AutoLogic \
  --routine _04_HMI \
  --rung 0 \
  --out rung0.svg
```

---

## GitHub Actions CI Gate Example

When your controls team commits `.L5X` exports alongside binary `.ACD` backups (or extracts `.L5X` via [RungLens `.ACD -> .L5X`](https://runglens.dtclens.com/acd-to-l5x)), add a 5-second duplicate-coil check to pull requests:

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

---

## Supported Scope & Technical Boundaries

- **Supported**: Relay Ladder Logic (`RLL`) mnemonics, nested parallel branches, Controller & Program Tags, User-Defined Data Types (`UDTs`) with member descriptions, Add-On Instruction (`AOI`) ladder routines, and `1756`/`5069` hardware I/O module trees.
- **Flagged Transparently**: Structured Text (`ST`), Function Block Diagram (`FBD`), Sequential Function Chart (`SFC`), and vendor AES source-protected (`EncodedData`) routines are counted in `audit` inventory summaries without graphical ladder rendering.
- **Binary `.ACD` Containers**: Plain Node.js `l5x-inspector` reads `.L5X` XML files. To unpack binary `.ACD` databases (`Comps.Dat`, `SbRegion.Dat`, `Comments.Dat`) offline without uploading plant IP, open [https://runglens.dtclens.com](https://runglens.dtclens.com).

---

## Trademark Independence & Safety Disclaimer

`l5x-inspector` and [RungLens](https://runglens.dtclens.com) are independent open-source and engineering documentation tools, not affiliated with, endorsed by, or sponsored by any PLC hardware manufacturer. File extensions (`.L5X`, `.ACD`) and hardware catalog codes are referenced strictly for technical interoperability. Always verify control logic and safety interlocks against official OEM engineering tools, physical schematics, and plant LOTO procedures before commissioning equipment.

## License

MIT
