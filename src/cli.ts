#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseL5xProject } from "../../runglens/src/core/l5x-parser";
import { renderRungSvg } from "../../runglens/src/core/ladder-svg";
import { SAMPLE_BREWERY_L5X } from "../../runglens/src/core/sample-brewery-l5x";

function printHelp(): void {
  console.log(`l5x-inspector v1.0.0 — Local .L5X PLC Static Analyzer, Destructive XREF & SVG Exporter

Usage:
  l5x-inspector audit <file.L5X | --sample> [--json] [--fail-on-hazards]
  l5x-inspector xref  <file.L5X | --sample> <TagName> [--writes-only] [--json]
  l5x-inspector svg   <file.L5X | --sample> --program <Name> --routine <Name> --rung <Num> [--out <file.svg>]

Commands:
  audit   Summarize controller metadata, programs/AOIs, hardware I/O modules, and program-scoped
          [MULTI-OTE] duplicate-coil hazards (exits 1 when --fail-on-hazards detects collisions).
  xref    Trace every destructive write (OTE/OTL/OTU/MOV/CPT/COP/TON...) and read condition for a tag.
  svg     Render a single Relay Ladder Logic (RLL) rung to a standalone ANSI / NFPA-79 vector <svg>.

Need to open binary .ACD archives offline, compare 2 revisions graphically, or print searchable PDF binders?
  -> https://runglens.dtclens.com (100% client-side browser WebAssembly, 0 bytes uploaded)
`);
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function loadXmlInput(targetArg: string | undefined, useSample: boolean): { xml: string; label: string } {
  if (useSample || targetArg === "--sample") {
    return { xml: SAMPLE_BREWERY_L5X, label: "brewery-sample.L5X" };
  }
  if (!targetArg || targetArg.startsWith("--")) {
    console.error("Error: Missing .L5X file path (or pass --sample to run against the built-in industrial sample).");
    process.exit(2);
  }
  if (/\.acd$/i.test(targetArg)) {
    console.error(
      `Error: "${targetArg}" is a binary .ACD archive.\n` +
        `l5x-inspector parses plain-text .L5X XML exports in Node.js.\n` +
        `To unpack binary .ACD files 100% locally in WebAssembly (0 bytes uploaded) or extract .ACD -> .L5X:\n` +
        `  https://runglens.dtclens.com/acd-to-l5x`,
    );
    process.exit(2);
  }
  const abs = resolve(process.cwd(), targetArg);
  return { xml: readFileSync(abs, "utf8"), label: targetArg };
}

function main(): void {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.length === 0 || rawArgs.includes("-h") || rawArgs.includes("--help")) {
    printHelp();
    return;
  }

  const cmd = rawArgs[0]!;
  const rest = rawArgs.slice(1);
  const useSample = rest.includes("--sample");
  const jsonOut = rest.includes("--json");
  const positional = rest.filter((a, i) => {
    if (a.startsWith("--")) return false;
    const prev = i > 0 ? rest[i - 1] : "";
    if (prev === "--program" || prev === "--routine" || prev === "--rung" || prev === "--out") return false;
    return true;
  });

  if (cmd === "audit") {
    const failOnHazards = rest.includes("--fail-on-hazards");
    const { xml, label } = loadXmlInput(positional[0], useSample);
    const t0 = performance.now();
    const proj = parseL5xProject(xml);
    const elapsedMs = Math.round((performance.now() - t0) * 10) / 10;
    const hazards = proj.xrefSummaries.filter((s) => s.multipleOteHazard);
    const encryptedCount = [...proj.programs, ...proj.aois]
      .flatMap((p) => p.routines)
      .filter((r) => r.isEncrypted).length;

    if (jsonOut) {
      console.log(
        JSON.stringify(
          {
            source: label,
            parseTimeMs: elapsedMs,
            controller: proj.controller,
            stats: proj.stats,
            encryptedRoutineCount: encryptedCount,
            duplicateOteHazardCount: hazards.length,
            duplicateOteHazards: hazards.map((h) => ({
              baseTag: h.baseTag,
              scope: h.scope,
              dataType: h.dataType,
              writeCount: h.writeCount,
              readCount: h.readCount,
              oteLocations: proj
                .lookupXref(h.baseTag)
                .filter((o) => o.opcode === "OTE" && o.access === "write")
                .map((o) => `${o.programKind}:${o.programName}/${o.routineName}#Rung${o.rungNumber} (${o.rawOperand})`),
            })),
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`Controller : ${proj.controller.name} (${proj.controller.processorType || "N/A"}, v${proj.controller.softwareRevision || "?"})`);
      console.log(`Source     : ${label} (parsed in ${elapsedMs} ms)`);
      console.log(
        `Inventory  : ${proj.stats.programCount} programs, ${proj.stats.aoiCount} AOIs, ${proj.stats.routineCount} routines, ` +
          `${proj.stats.totalRungCount} RLL rungs, ${proj.stats.controllerTagCount + proj.stats.programTagCount} tags, ` +
          `${proj.stats.udtCount} UDTs, ${proj.stats.moduleCount} I/O modules`,
      );
      if (encryptedCount > 0 || proj.stats.nonRllRoutineCount > 0) {
        console.log(
          `Boundaries : ${proj.stats.nonRllRoutineCount} non-RLL routine(s) (ST/FBD/SFC), ${encryptedCount} source-protected routine(s)`,
        );
      }
      console.log(`Hazards    : ${hazards.length} program-scoped [MULTI-OTE] duplicate coil hazard(s)`);
      for (const h of hazards) {
        const locs = proj
          .lookupXref(h.baseTag)
          .filter((o) => o.opcode === "OTE" && o.access === "write")
          .map((o) => `${o.programName}/${o.routineName}#R${o.rungNumber}`)
          .join(", ");
        console.log(`  ! [MULTI-OTE] ${h.baseTag} [${h.scope}] (${h.dataType || "tag"}) -> ${locs}`);
      }
    }

    if (failOnHazards && hazards.length > 0) {
      process.exit(1);
    }
    return;
  }

  if (cmd === "xref") {
    const writesOnly = rest.includes("--writes-only");
    const fileArg = useSample ? "--sample" : positional[0];
    const tagQuery = (useSample ? positional[0] : positional[1]) || "";
    if (!tagQuery) {
      console.error("Error: Provide a tag name to inspect, e.g. `l5x-inspector xref project.L5X Pump_01_Cmd`");
      process.exit(2);
    }
    const { xml } = loadXmlInput(fileArg, useSample);
    const proj = parseL5xProject(xml);
    const qLower = tagQuery.toLowerCase();
    const matches = proj.xrefSummaries.filter(
      (s) => s.baseTag.toLowerCase() === qLower || s.baseTag.toLowerCase().includes(qLower),
    );

    if (jsonOut) {
      console.log(
        JSON.stringify(
          matches.map((m) => ({
            ...m,
            hits: proj.lookupXref(m.baseTag).filter((h) => !writesOnly || h.access === "write"),
          })),
          null,
          2,
        ),
      );
      return;
    }
    if (matches.length === 0) {
      console.log(`No XREF occurrences found matching "${tagQuery}".`);
      return;
    }
    for (const m of matches) {
      const hazardBadge = m.multipleOteHazard ? " [MULTI-OTE HAZARD]" : "";
      console.log(`\nTag: ${m.baseTag} [${m.scope}] (${m.dataType || "unknown"})${hazardBadge} — ${m.writeCount} write(s), ${m.readCount} read(s)`);
      if (m.description) console.log(`  Description: ${m.description}`);
      for (const occ of proj.lookupXref(m.baseTag)) {
        if (writesOnly && occ.access !== "write") continue;
        const badge = occ.access === "write" ? "WRITE" : "READ ";
        console.log(
          `  [${badge}] ${occ.opcode.padEnd(5)} ${occ.rawOperand.padEnd(32)} @ ${occ.programName}/${occ.routineName} Rung #${occ.rungNumber}`,
        );
      }
    }
    return;
  }

  if (cmd === "svg") {
    const { xml } = loadXmlInput(positional[0], useSample);
    const progName = getFlagValue(rest, "--program") || "";
    const routName = getFlagValue(rest, "--routine") || "";
    const rungNumRaw = getFlagValue(rest, "--rung");
    const outPath = getFlagValue(rest, "--out");
    if (!progName || !routName || rungNumRaw === undefined) {
      console.error("Error: svg requires --program <Name> --routine <Name> --rung <Number> [--out <file.svg>]");
      process.exit(2);
    }
    const rungNum = Number(rungNumRaw);
    const proj = parseL5xProject(xml);
    const container =
      proj.programs.find((p) => p.name.toLowerCase() === progName.toLowerCase()) ||
      proj.aois.find((a) => a.name.toLowerCase() === progName.toLowerCase());
    if (!container) {
      console.error(`Error: Program or AOI "${progName}" not found.`);
      process.exit(2);
    }
    const routine = container.routines.find((r) => r.name.toLowerCase() === routName.toLowerCase());
    if (!routine) {
      const avail = container.routines.map((r) => `${r.name} (${r.type})`).join(", ");
      console.error(`Error: Routine "${routName}" not found inside "${container.name}". Available: ${avail}`);
      process.exit(2);
    }
    const rung = routine.rungs.find((r) => r.number === rungNum);
    if (!rung) {
      console.error(`Error: Rung #${rungNum} not found in ${container.name}/${routine.name}.`);
      process.exit(2);
    }
    const lookup = proj.createTagDescriptionLookup(container.name);
    const svg = renderRungSvg({
      rungNumber: rung.number,
      rungText: rung.text,
      rungComment: rung.comment,
      tagDescriptions: lookup,
    });
    if (outPath) {
      const absOut = resolve(process.cwd(), outPath);
      writeFileSync(absOut, svg, "utf8");
      console.log(`Wrote ANSI ladder schematic SVG (${svg.length} B) -> ${absOut}`);
    } else {
      process.stdout.write(svg + "\n");
    }
    return;
  }

  console.error(`Unknown command "${cmd}". Run l5x-inspector --help for usage.`);
  process.exit(2);
}

main();
