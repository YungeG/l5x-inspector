#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseL5xProject } from "../../runglens/src/core/l5x-parser";
import { renderRungSvg } from "../../runglens/src/core/ladder-svg";
import { SAMPLE_BREWERY_L5X } from "../../runglens/src/core/sample-brewery-l5x";

const VERSION = "1.1.0";

function printHelp(): void {
  console.log(`l5x-inspector v${VERSION} — Local .L5X PLC Static Analyzer, Destructive XREF, SVG Exporter & MCP Server

Usage:
  l5x-inspector audit <file.L5X | --sample> [--json] [--fail-on-hazards]
  l5x-inspector xref  <file.L5X | --sample> <TagName> [--writes-only] [--json]
  l5x-inspector svg   <file.L5X | --sample> --program <Name> --routine <Name> --rung <Num> [--out <file.svg>]
  l5x-inspector mcp

Commands:
  audit   Summarize controller metadata, programs/AOIs, hardware I/O modules, and program-scoped
          [MULTI-OTE] duplicate-coil hazards (exits 1 when --fail-on-hazards detects collisions).
  xref    Trace every destructive write (OTE/OTL/OTU/MOV/CPT/COP/TON...) and read condition for a tag.
  svg     Render a single Relay Ladder Logic (RLL) rung to a standalone ANSI / NFPA-79 vector <svg>.
  mcp     Run local stdio JSON-RPC 2.0 MCP server (exposes audit, xref, and svg tools 100% offline).

Note: Parses plain-text .L5X XML exports. Browser WebAssembly .ACD unpacker: https://runglens.dtclens.com
`);
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return undefined;
}

function resolveXmlInput(targetArg: string | undefined, useSample: boolean): { xml: string; label: string } {
  if (useSample || targetArg === "--sample") {
    return { xml: SAMPLE_BREWERY_L5X, label: "brewery-sample.L5X" };
  }
  if (!targetArg || targetArg.startsWith("--")) {
    throw new Error("Missing .L5X file path (or pass --sample / useSample=true to run against the built-in sample).");
  }
  if (/\.acd$/i.test(targetArg)) {
    throw new Error(
      `"${targetArg}" is a binary .ACD archive. l5x-inspector parses plain-text .L5X XML exports in Node.js. Unpack .ACD 100% locally in WebAssembly (0 bytes uploaded) at https://runglens.dtclens.com/acd-to-l5x`,
    );
  }
  const abs = resolve(process.cwd(), targetArg);
  return { xml: readFileSync(abs, "utf8"), label: targetArg };
}

function loadXmlInput(targetArg: string | undefined, useSample: boolean): { xml: string; label: string } {
  try {
    return resolveXmlInput(targetArg, useSample);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}

function buildAuditPayload(xml: string, label: string) {
  const t0 = performance.now();
  const proj = parseL5xProject(xml);
  const elapsedMs = Math.round((performance.now() - t0) * 10) / 10;
  const hazards = proj.xrefSummaries.filter((s) => s.multipleOteHazard);
  const encryptedCount = [...proj.programs, ...proj.aois]
    .flatMap((p) => p.routines)
    .filter((r) => r.isEncrypted).length;
  return {
    proj,
    hazards,
    encryptedCount,
    json: {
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
  };
}

function buildXrefPayload(xml: string, tagQuery: string, writesOnly: boolean) {
  const proj = parseL5xProject(xml);
  const qLower = tagQuery.toLowerCase();
  const matches = proj.xrefSummaries.filter(
    (s) => s.baseTag.toLowerCase() === qLower || s.baseTag.toLowerCase().includes(qLower),
  );
  return {
    proj,
    matches,
    json: matches.map((m) => ({
      ...m,
      hits: proj.lookupXref(m.baseTag).filter((h) => !writesOnly || h.access === "write"),
    })),
  };
}

function buildRungSvgResult(xml: string, progName: string, routName: string, rungNum: number): string {
  const proj = parseL5xProject(xml);
  const container =
    proj.programs.find((p) => p.name.toLowerCase() === progName.toLowerCase()) ||
    proj.aois.find((a) => a.name.toLowerCase() === progName.toLowerCase());
  if (!container) {
    throw new Error(`Program or AOI "${progName}" not found.`);
  }
  const routine = container.routines.find((r) => r.name.toLowerCase() === routName.toLowerCase());
  if (!routine) {
    const avail = container.routines.map((r) => `${r.name} (${r.type})`).join(", ");
    throw new Error(`Routine "${routName}" not found inside "${container.name}". Available: ${avail}`);
  }
  const rung = routine.rungs.find((r) => r.number === rungNum);
  if (!rung) {
    throw new Error(`Rung #${rungNum} not found in ${container.name}/${routine.name}.`);
  }
  const lookup = proj.createTagDescriptionLookup(container.name);
  return renderRungSvg({
    rungNumber: rung.number,
    rungText: rung.text,
    rungComment: rung.comment,
    tagDescriptions: lookup,
  });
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
    const { proj, hazards, encryptedCount, json } = buildAuditPayload(xml, label);

    if (jsonOut) {
      console.log(JSON.stringify(json, null, 2));
    } else {
      console.log(`Controller : ${proj.controller.name} (${proj.controller.processorType || "N/A"}, v${proj.controller.softwareRevision || "?"})`);
      console.log(`Source     : ${label} (parsed in ${json.parseTimeMs} ms)`);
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
    const { proj, matches, json } = buildXrefPayload(xml, tagQuery, writesOnly);

    if (jsonOut) {
      console.log(JSON.stringify(json, null, 2));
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
    let svg: string;
    try {
      svg = buildRungSvgResult(xml, progName, routName, rungNum);
    } catch (err) {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(2);
    }
    if (outPath) {
      const absOut = resolve(process.cwd(), outPath);
      writeFileSync(absOut, svg, "utf8");
      console.log(`Wrote ANSI ladder schematic SVG (${svg.length} B) -> ${absOut}`);
    } else {
      process.stdout.write(svg + "\n");
    }
    return;
  }

  if (cmd === "mcp") {
    startMcpStdioServer();
    return;
  }

  console.error(`Unknown command "${cmd}". Run l5x-inspector --help for usage.`);
  process.exit(2);
}

const MCP_TOOLS = [
  {
    name: "audit_l5x_controller",
    description:
      "Inspect a local plain-text .L5X PLC XML export: controller metadata, programs/AOIs/UDTs/I/O module counts, and program-scoped [MULTI-OTE] duplicate-coil hazards.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "Local path to .L5X export file" },
        useSample: { type: "boolean", description: "Set true to inspect the built-in brewery sample controller" },
      },
    },
  },
  {
    name: "trace_l5x_tag_xref",
    description:
      "Trace every destructive write (OTE, OTL, OTU, MOV, CPT, COP, FAL, TON, CTU) and read condition for a PLC tag across programs and AOIs.",
    inputSchema: {
      type: "object",
      properties: {
        tagQuery: { type: "string", description: "Controller or program tag name (exact or substring)" },
        filePath: { type: "string", description: "Local path to .L5X export file" },
        useSample: { type: "boolean", description: "Set true to query the built-in brewery sample controller" },
        writesOnly: { type: "boolean", description: "Return only destructive write instructions" },
      },
      required: ["tagQuery"],
    },
  },
  {
    name: "render_l5x_rung_svg",
    description:
      "Render a single Relay Ladder Logic (RLL) rung from a .L5X PLC export into a standalone ANSI / NFPA-79 vector <svg> schematic.",
    inputSchema: {
      type: "object",
      properties: {
        programName: { type: "string", description: "Program or AOI name (e.g. MashCooler_AutoLogic)" },
        routineName: { type: "string", description: "Routine name (e.g. _04_HMI)" },
        rungNumber: { type: "number", description: "Zero-based rung number (e.g. 0)" },
        filePath: { type: "string", description: "Local path to .L5X export file" },
        useSample: { type: "boolean", description: "Set true to render from the built-in brewery sample" },
      },
      required: ["programName", "routineName", "rungNumber"],
    },
  },
];

function writeMcpMessage(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function startMcpStdioServer(): void {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (rawLine) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    let rpc: { id?: unknown; method?: string; params?: Record<string, unknown> };
    try {
      rpc = JSON.parse(trimmed);
    } catch {
      writeMcpMessage({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }

    const hasId = Object.prototype.hasOwnProperty.call(rpc, "id") && rpc.id !== undefined;
    const id = rpc.id ?? null;
    const method = String(rpc.method || "");

    if (method === "notifications/initialized" || method === "notifications/cancelled") return;
    if (method === "ping") {
      if (hasId) writeMcpMessage({ jsonrpc: "2.0", id, result: {} });
      return;
    }
    if (method === "initialize") {
      writeMcpMessage({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: String(rpc.params?.protocolVersion || "2025-03-26"),
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "l5x-inspector", version: VERSION },
        },
      });
      return;
    }
    if (method === "resources/list") {
      writeMcpMessage({ jsonrpc: "2.0", id, result: { resources: [] } });
      return;
    }
    if (method === "prompts/list") {
      writeMcpMessage({ jsonrpc: "2.0", id, result: { prompts: [] } });
      return;
    }
    if (method === "tools/list") {
      writeMcpMessage({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } });
      return;
    }
    if (method === "tools/call") {
      const toolName = String(rpc.params?.name || "");
      const args = (rpc.params?.arguments || {}) as Record<string, unknown>;
      try {
        const useSample = Boolean(args.useSample) || !args.filePath;
        const { xml, label } = resolveXmlInput(
          typeof args.filePath === "string" ? args.filePath : undefined,
          useSample,
        );
        if (toolName === "audit_l5x_controller") {
          const { json } = buildAuditPayload(xml, label);
          writeMcpMessage({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(json, null, 2) }] },
          });
          return;
        }
        if (toolName === "trace_l5x_tag_xref") {
          const tagQuery = String(args.tagQuery || "").trim();
          if (!tagQuery) throw new Error("tagQuery is required.");
          const { json } = buildXrefPayload(xml, tagQuery, Boolean(args.writesOnly));
          writeMcpMessage({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(json, null, 2) }] },
          });
          return;
        }
        if (toolName === "render_l5x_rung_svg") {
          const programName = String(args.programName || "");
          const routineName = String(args.routineName || "");
          const rungNumber = Number(args.rungNumber);
          if (!programName || !routineName || !Number.isFinite(rungNumber)) {
            throw new Error("programName, routineName, and finite rungNumber are required.");
          }
          const svg = buildRungSvgResult(xml, programName, routineName, rungNumber);
          writeMcpMessage({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: svg }] },
          });
          return;
        }
        writeMcpMessage({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${toolName}` } });
      } catch (err) {
        writeMcpMessage({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
          },
        });
      }
      return;
    }

    if (hasId) {
      writeMcpMessage({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  });
}

main();
