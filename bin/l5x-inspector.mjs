#!/usr/bin/env node

// src/cli.ts
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

// ../runglens/src/core/rll-ast.ts
var COMPARE_OPCODES = new Set(["EQU", "NEQ", "LES", "LEQ", "GRT", "GEQ", "LIM", "MEQ", "CMP"]);
var ONESHOT_OPCODES = new Set(["ONS", "OSR", "OSF"]);
var SHORT_OPCODES = new Set(["NOP", "AFI"]);
var WRITE_FIRST_ARG_OPCODES = new Set([
  "OTE",
  "OTL",
  "OTU",
  "CLR",
  "RES",
  "TON",
  "TOF",
  "RTO",
  "CTU",
  "CTD",
  "CPT",
  "OSR",
  "OSF",
  "ONS"
]);
var WRITE_LAST_ARG_OPCODES = new Set([
  "MOV",
  "MVM",
  "ADD",
  "SUB",
  "MUL",
  "DIV",
  "MOD",
  "SQR",
  "NEG",
  "ABS",
  "AND",
  "OR",
  "XOR",
  "NOT",
  "DTOS",
  "STOD",
  "RTOS",
  "STOR",
  "UPPER",
  "LOWER"
]);
var WRITE_SECOND_ARG_OPCODES = new Set(["COP", "CPS", "FLL"]);
function classifyOpcode(opcodeRaw) {
  const op = opcodeRaw.toUpperCase();
  if (op === "XIC")
    return { visualKind: "contact_no", isOutput: false };
  if (op === "XIO")
    return { visualKind: "contact_nc", isOutput: false };
  if (ONESHOT_OPCODES.has(op))
    return { visualKind: "oneshot", isOutput: false };
  if (SHORT_OPCODES.has(op))
    return { visualKind: "short", isOutput: op === "NOP" };
  if (op === "OTE")
    return { visualKind: "coil", isOutput: true };
  if (op === "OTL")
    return { visualKind: "coil_latch", isOutput: true };
  if (op === "OTU")
    return { visualKind: "coil_unlatch", isOutput: true };
  if (COMPARE_OPCODES.has(op))
    return { visualKind: "compare", isOutput: false };
  return { visualKind: "box", isOutput: true };
}
function splitArgsBalanced(raw) {
  const trimmed = raw.trim();
  if (!trimmed)
    return [];
  const args = [];
  let cur = "";
  let parenDepth = 0;
  let brackDepth = 0;
  let quoteChar = null;
  for (let i = 0;i < raw.length; i++) {
    const ch = raw[i];
    if (quoteChar) {
      cur += ch;
      if ((ch === "$" || ch === "\\") && i + 1 < raw.length) {
        cur += raw[++i];
        continue;
      }
      if (ch === quoteChar) {
        quoteChar = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quoteChar = ch;
      cur += ch;
      continue;
    }
    if (!quoteChar) {
      if (ch === "(")
        parenDepth++;
      else if (ch === ")" && parenDepth > 0)
        parenDepth--;
      else if (ch === "[")
        brackDepth++;
      else if (ch === "]" && brackDepth > 0)
        brackDepth--;
      else if (ch === "," && parenDepth === 0 && brackDepth === 0) {
        args.push(cur.trim());
        cur = "";
        continue;
      }
    }
    cur += ch;
  }
  args.push(cur.trim());
  return args;
}
function tokenizeRung(rungTextRaw) {
  const src = rungTextRaw.trim().replace(/;+\s*$/, "");
  const tokens = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === `
`) {
      i++;
      continue;
    }
    if (ch === "[") {
      tokens.push({ type: "lbrack" });
      i++;
      continue;
    }
    if (ch === "]") {
      tokens.push({ type: "rbrack" });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i++;
      continue;
    }
    if (ch === ";") {
      i++;
      continue;
    }
    const startId = i;
    while (i < n && /[A-Za-z0-9_:]/.test(src[i]))
      i++;
    const opcode = src.slice(startId, i).trim();
    while (i < n && (src[i] === " " || src[i] === "\t"))
      i++;
    if (opcode && i < n && src[i] === "(") {
      i++;
      const argStart = i;
      let depth = 1;
      let quoteChar = null;
      while (i < n && depth > 0) {
        const c = src[i];
        if (quoteChar) {
          if ((c === "$" || c === "\\") && i + 1 < n) {
            i += 2;
            continue;
          }
          if (c === quoteChar)
            quoteChar = null;
        } else if (c === "'" || c === '"') {
          quoteChar = c;
        } else {
          if (c === "(")
            depth++;
          else if (c === ")")
            depth--;
        }
        i++;
      }
      const rawArgs = src.slice(argStart, Math.max(argStart, i - 1));
      tokens.push({
        type: "instr",
        opcode,
        args: splitArgsBalanced(rawArgs)
      });
    } else if (opcode) {
      tokens.push({ type: "instr", opcode, args: [] });
    } else {
      i++;
    }
  }
  return tokens;
}
function parseRungMnemonic(rungText) {
  const tokens = tokenizeRung(rungText);
  let pos = 0;
  function parseSeries(stopOnBranchSep) {
    const items = [];
    while (pos < tokens.length) {
      const tok = tokens[pos];
      if (tok.type === "rbrack" || stopOnBranchSep && tok.type === "comma") {
        break;
      }
      if (tok.type === "comma") {
        pos++;
        continue;
      }
      if (tok.type === "lbrack") {
        pos++;
        const legs = [];
        legs.push(parseSeries(true));
        while (pos < tokens.length && tokens[pos].type === "comma") {
          pos++;
          legs.push(parseSeries(true));
        }
        if (pos < tokens.length && tokens[pos].type === "rbrack") {
          pos++;
        }
        items.push({ kind: "branch", legs });
        continue;
      }
      if (tok.type === "instr") {
        pos++;
        const { visualKind, isOutput } = classifyOpcode(tok.opcode);
        items.push({
          kind: "instruction",
          opcode: tok.opcode.toUpperCase(),
          visualKind,
          args: tok.args,
          isOutput
        });
      }
    }
    return { kind: "series", items };
  }
  return parseSeries(false);
}
var RESERVED_LITERALS = new Set(["?", "TRUE", "FALSE", "NAN", "INF"]);
function extractBaseTagName(operand) {
  const trimmed = operand.trim();
  if (!trimmed || RESERVED_LITERALS.has(trimmed.toUpperCase()))
    return null;
  if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed))
    return null;
  if (/^\d+#[0-9A-Fa-f_]+$/.test(trimmed))
    return null;
  if (trimmed.startsWith("'") && trimmed.endsWith("'") || trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return null;
  }
  const m = /^(?:Program:[A-Za-z0-9_]+\.)?([A-Za-z_][A-Za-z0-9_]*(?::[A-Za-z0-9_]+)*)/.exec(trimmed);
  if (!m)
    return null;
  const base = m[1];
  if (RESERVED_LITERALS.has(base.toUpperCase()))
    return null;
  return base;
}
function normalizeTagPath(operand) {
  const base = extractBaseTagName(operand);
  if (!base)
    return null;
  const trimmed = operand.trim();
  if (/^[A-Za-z_][A-Za-z0-9_.:[\]]*$/.test(trimmed)) {
    return trimmed;
  }
  return base;
}
function extractRungTagRefs(ast) {
  const refs = [];
  function recordOperand(raw, access, opcode) {
    const base = extractBaseTagName(raw);
    const full = normalizeTagPath(raw);
    if (base && full) {
      refs.push({ rawOperand: full, baseTag: base, access, opcode });
    } else if (raw.includes("(") || /[+\-*/<>]/.test(raw)) {
      const idRe = /[A-Za-z_][A-Za-z0-9_:]*(?:\.[A-Za-z0-9_]+|\[[0-9A-Za-z_]+\])*/g;
      let m;
      while ((m = idRe.exec(raw)) !== null) {
        const tok = m[0];
        const b = extractBaseTagName(tok);
        if (b && tok.toUpperCase() !== opcode) {
          refs.push({ rawOperand: tok, baseTag: b, access: "read", opcode });
        }
      }
    }
  }
  function walk(node) {
    if (node.kind === "series") {
      for (const it of node.items)
        walk(it);
      return;
    }
    if (node.kind === "branch") {
      for (const leg of node.legs)
        walk(leg);
      return;
    }
    const op = node.opcode;
    const args = node.args;
    if (op === "JSR")
      return;
    if (WRITE_FIRST_ARG_OPCODES.has(op)) {
      args.forEach((arg, idx) => recordOperand(arg, idx === 0 ? "write" : "read", op));
    } else if (WRITE_LAST_ARG_OPCODES.has(op) && args.length >= 2) {
      args.forEach((arg, idx) => recordOperand(arg, idx === args.length - 1 ? "write" : "read", op));
    } else if (WRITE_SECOND_ARG_OPCODES.has(op) && args.length >= 2) {
      args.forEach((arg, idx) => recordOperand(arg, idx === 1 ? "write" : "read", op));
    } else {
      args.forEach((arg) => recordOperand(arg, "read", op));
    }
  }
  walk(ast);
  return refs;
}

// ../runglens/src/core/l5x-parser.ts
function decodeXmlText(raw) {
  if (!raw)
    return "";
  let s = raw;
  if (s.includes("<![CDATA[")) {
    s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  }
  if (!s.includes("&"))
    return s.trim();
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec))).replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/&amp;/g, "&").trim();
}
function parseXmlAttrs(attrText) {
  const attrs = {};
  const re = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    const key = m[1];
    const val = m[2] !== undefined ? m[2] : m[3] ?? "";
    attrs[key] = val.includes("&") ? decodeXmlText(val) : val;
  }
  return attrs;
}
function isNameBoundary(ch) {
  return !ch || ch === " " || ch === "\t" || ch === "\r" || ch === `
` || ch === ">" || ch === "/";
}
function parseL5xProject(xml) {
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  const len = xml.length;
  const controller = {
    name: "Untitled_Controller",
    processorType: "Unknown",
    softwareRevision: "",
    majorRev: "",
    minorRev: "",
    projectCreationDate: "",
    lastModifiedDate: "",
    exportDate: "",
    description: ""
  };
  const dataTypes = [];
  const modules = [];
  const controllerTags = [];
  const programs = [];
  const aois = [];
  const stack = [];
  let curDataType = null;
  let curMember = null;
  let curModule = null;
  let curTag = null;
  let curProgram = null;
  let curRoutine = null;
  let curRung = null;
  let textCaptureTarget = null;
  let textCaptureStart = -1;
  let pos = 0;
  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1)
      break;
    const c1 = xml[lt + 1];
    if (c1 === "!" && xml[lt + 2] === "-" && xml[lt + 3] === "-") {
      const endComment = xml.indexOf("-->", lt + 4);
      pos = endComment === -1 ? len : endComment + 3;
      continue;
    }
    if (c1 === "!" && xml.startsWith("<![CDATA[", lt)) {
      const endCdata = xml.indexOf("]]>", lt + 9);
      pos = endCdata === -1 ? len : endCdata + 3;
      continue;
    }
    if (c1 === "?") {
      const endPi = xml.indexOf("?>", lt + 2);
      pos = endPi === -1 ? len : endPi + 2;
      continue;
    }
    if (c1 === "/") {
      const gt2 = xml.indexOf(">", lt + 2);
      if (gt2 === -1)
        break;
      const closeName = xml.slice(lt + 2, gt2).trim();
      if (textCaptureTarget && textCaptureStart !== -1) {
        const rawInner = xml.slice(textCaptureStart, lt);
        if (textCaptureTarget === "description" && closeName === "Description") {
          const decoded = decodeXmlText(rawInner);
          const parent2 = stack[stack.length - 2];
          if (parent2 === "Member" && curMember)
            curMember.description = decoded;
          else if (parent2 === "DataType" && curDataType)
            curDataType.description = decoded;
          else if (parent2 === "Module" && curModule)
            curModule.description = decoded;
          else if ((parent2 === "Tag" || parent2 === "Parameter" || parent2 === "LocalTag") && curTag) {
            curTag.description = decoded;
          } else if (parent2 === "Routine" && curRoutine)
            curRoutine.description = decoded;
          else if ((parent2 === "Program" || parent2 === "AddOnInstructionDefinition") && curProgram) {
            curProgram.description = decoded;
          } else if (parent2 === "Controller")
            controller.description = decoded;
          textCaptureTarget = null;
          textCaptureStart = -1;
        } else if (textCaptureTarget === "comment" && closeName === "Comment") {
          if (curRung)
            curRung.comment = decodeXmlText(rawInner);
          textCaptureTarget = null;
          textCaptureStart = -1;
        } else if (textCaptureTarget === "rungText" && closeName === "Text") {
          if (curRung && stack[stack.length - 2] === "Rung") {
            curRung.text = decodeXmlText(rawInner);
          }
          textCaptureTarget = null;
          textCaptureStart = -1;
        } else if (textCaptureTarget === "stLine" && closeName === "Line") {
          if (curRoutine)
            curRoutine.stLines.push(decodeXmlText(rawInner));
          textCaptureTarget = null;
          textCaptureStart = -1;
        }
      }
      if (closeName === "Member")
        curMember = null;
      else if (closeName === "DataType")
        curDataType = null;
      else if (closeName === "Module")
        curModule = null;
      else if (closeName === "Tag" || closeName === "Parameter" || closeName === "LocalTag")
        curTag = null;
      else if (closeName === "Rung")
        curRung = null;
      else if (closeName === "Routine" || closeName === "EncodedData") {
        if (closeName === "Routine")
          curRoutine = null;
      } else if (closeName === "Program" || closeName === "AddOnInstructionDefinition") {
        curProgram = null;
      }
      if (stack.length > 0 && stack[stack.length - 1] === closeName) {
        stack.pop();
      } else {
        const idx = stack.lastIndexOf(closeName);
        if (idx !== -1)
          stack.length = idx;
      }
      pos = gt2 + 1;
      continue;
    }
    if (c1 === "D" && xml[lt + 2] === "a" && xml[lt + 3] === "t" && xml[lt + 4] === "a" && isNameBoundary(xml[lt + 5])) {
      const gt2 = xml.indexOf(">", lt + 5);
      if (gt2 === -1)
        break;
      if (xml[gt2 - 1] === "/") {
        pos = gt2 + 1;
        continue;
      }
      let depth = 1;
      let scan = gt2 + 1;
      while (scan < len && depth > 0) {
        const nextLt = xml.indexOf("<", scan);
        if (nextLt === -1) {
          scan = len;
          break;
        }
        if (xml[nextLt + 1] === "/" && xml.startsWith("</Data", nextLt) && isNameBoundary(xml[nextLt + 6])) {
          const closeGt = xml.indexOf(">", nextLt + 6);
          scan = closeGt === -1 ? len : closeGt + 1;
          depth--;
        } else if (xml[nextLt + 1] === "D" && xml.startsWith("<Data", nextLt) && isNameBoundary(xml[nextLt + 5])) {
          const openGt = xml.indexOf(">", nextLt + 5);
          if (openGt === -1) {
            scan = len;
            break;
          }
          if (xml[openGt - 1] !== "/")
            depth++;
          scan = openGt + 1;
        } else if (xml.startsWith("<![CDATA[", nextLt)) {
          const endCd = xml.indexOf("]]>", nextLt + 9);
          scan = endCd === -1 ? len : endCd + 3;
        } else {
          scan = nextLt + 1;
        }
      }
      pos = scan;
      continue;
    }
    let gt = lt + 1;
    let inQuote = null;
    while (gt < len) {
      const ch = xml[gt];
      if (inQuote) {
        if (ch === inQuote)
          inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === ">") {
        break;
      }
      gt++;
    }
    if (gt >= len)
      break;
    const selfClosing = xml[gt - 1] === "/";
    const innerTag = xml.slice(lt + 1, selfClosing ? gt - 1 : gt);
    let nameEnd = 0;
    while (nameEnd < innerTag.length && !isNameBoundary(innerTag[nameEnd])) {
      nameEnd++;
    }
    const tagName = innerTag.slice(0, nameEnd);
    const attrSlice = innerTag.slice(nameEnd);
    const parent = stack[stack.length - 1] || "";
    if (tagName === "RSLogix5000Content") {
      const a = parseXmlAttrs(attrSlice);
      if (a.SoftwareRevision)
        controller.softwareRevision = a.SoftwareRevision;
      if (a.TargetName && controller.name === "Untitled_Controller")
        controller.name = a.TargetName;
      if (a.ExportDate)
        controller.exportDate = a.ExportDate;
    } else if (tagName === "Controller") {
      const a = parseXmlAttrs(attrSlice);
      if (a.Name)
        controller.name = a.Name;
      if (a.ProcessorType)
        controller.processorType = a.ProcessorType;
      if (a.MajorRev)
        controller.majorRev = a.MajorRev;
      if (a.MinorRev)
        controller.minorRev = a.MinorRev;
      if (!controller.softwareRevision && a.MajorRev) {
        controller.softwareRevision = `${a.MajorRev}.${a.MinorRev || "0"}`;
      }
      if (a.ProjectCreationDate)
        controller.projectCreationDate = a.ProjectCreationDate;
      if (a.LastModifiedDate)
        controller.lastModifiedDate = a.LastModifiedDate;
    } else if (tagName === "DataType" && parent === "DataTypes") {
      const a = parseXmlAttrs(attrSlice);
      const dt = {
        name: a.Name || "Unnamed_UDT",
        family: a.Family || "NoFamily",
        classType: a.Class || "User",
        description: "",
        members: []
      };
      dataTypes.push(dt);
      if (!selfClosing)
        curDataType = dt;
    } else if (tagName === "Member" && parent === "Members" && curDataType) {
      const a = parseXmlAttrs(attrSlice);
      const mem = {
        name: a.Name || "",
        dataType: a.DataType || "",
        dimension: a.Dimension || "0",
        radix: a.Radix || "",
        hidden: a.Hidden === "true",
        description: ""
      };
      curDataType.members.push(mem);
      if (!selfClosing)
        curMember = mem;
    } else if (tagName === "Module" && parent === "Modules") {
      const a = parseXmlAttrs(attrSlice);
      const mod = {
        name: a.Name || a.CatalogNumber || "Peripheral_Module",
        catalogNumber: a.CatalogNumber || "Unknown",
        vendor: a.Vendor || "",
        productType: a.ProductType || "",
        productCode: a.ProductCode || "",
        revision: a.Major ? `${a.Major}.${a.Minor || "0"}` : "",
        parentModule: a.ParentModule || "",
        parentModPortId: a.ParentModPortId || "",
        inhibited: a.Inhibited === "true",
        majorFault: a.MajorFault === "true",
        description: "",
        ports: []
      };
      modules.push(mod);
      if (!selfClosing)
        curModule = mod;
    } else if (tagName === "Port" && parent === "Ports" && curModule) {
      const a = parseXmlAttrs(attrSlice);
      curModule.ports.push({
        id: a.Id || "",
        address: a.Address || "",
        type: a.Type || "",
        upstream: a.Upstream === "true"
      });
    } else if (tagName === "Program" && parent === "Programs") {
      const a = parseXmlAttrs(attrSlice);
      const prog = {
        name: a.Name || "Unnamed_Program",
        kind: "Program",
        mainRoutineName: a.MainRoutineName || "",
        disabled: a.Disabled === "true",
        description: "",
        tags: [],
        routines: []
      };
      programs.push(prog);
      if (!selfClosing)
        curProgram = prog;
    } else if (tagName === "AddOnInstructionDefinition" && parent === "AddOnInstructionDefinitions") {
      const a = parseXmlAttrs(attrSlice);
      const aoi = {
        name: a.Name || "Unnamed_AOI",
        kind: "AOI",
        mainRoutineName: "Logic",
        disabled: false,
        description: "",
        tags: [],
        routines: []
      };
      aois.push(aoi);
      if (!selfClosing)
        curProgram = aoi;
    } else if (tagName === "Tag" && parent === "Tags" || tagName === "Parameter" && parent === "Parameters" && curProgram?.kind === "AOI" || tagName === "LocalTag" && parent === "LocalTags" && curProgram?.kind === "AOI") {
      const a = parseXmlAttrs(attrSlice);
      const scopeName = curProgram ? curProgram.name : "Controller";
      const t = {
        name: a.Name || "",
        scope: scopeName,
        tagType: tagName === "Parameter" ? `Param (${a.Usage || "Input"})` : a.TagType || "Base",
        aliasFor: a.AliasFor || "",
        dataType: a.DataType || (a.AliasFor ? "ALIAS" : ""),
        dimensions: a.Dimensions || a.Dimension || "",
        radix: a.Radix || "",
        externalAccess: a.ExternalAccess || "",
        constant: a.Constant === "true",
        description: ""
      };
      if (curProgram) {
        curProgram.tags.push(t);
      } else if (stack[stack.length - 2] === "Controller") {
        controllerTags.push(t);
      }
      if (!selfClosing)
        curTag = t;
    } else if ((tagName === "Routine" || tagName === "EncodedData") && parent === "Routines" && curProgram) {
      const a = parseXmlAttrs(attrSlice);
      const isEnc = tagName === "EncodedData" || a.Encrypted === "true";
      const routine = {
        name: a.Name || "Encrypted_Routine",
        type: isEnc ? a.EncryptedType || a.Type || "Encrypted" : a.Type || "RLL",
        description: "",
        isEncrypted: isEnc,
        rungs: [],
        stLines: []
      };
      curProgram.routines.push(routine);
      if (!selfClosing)
        curRoutine = routine;
    } else if (tagName === "EncodedData" && parent === "Routine" && curRoutine) {
      curRoutine.isEncrypted = true;
    } else if (tagName === "Rung" && parent === "RLLContent" && curRoutine) {
      const a = parseXmlAttrs(attrSlice);
      const rungNum = a.Number !== undefined ? Number(a.Number) : curRoutine.rungs.length;
      const rung = {
        number: Number.isFinite(rungNum) ? rungNum : curRoutine.rungs.length,
        type: a.Type || "N",
        comment: "",
        text: ""
      };
      curRoutine.rungs.push(rung);
      if (!selfClosing)
        curRung = rung;
    } else if (!selfClosing && tagName === "Description") {
      textCaptureTarget = "description";
      textCaptureStart = gt + 1;
    } else if (!selfClosing && tagName === "Comment" && parent === "Rung" && curRung) {
      textCaptureTarget = "comment";
      textCaptureStart = gt + 1;
    } else if (!selfClosing && tagName === "Text" && parent === "Rung" && curRung) {
      textCaptureTarget = "rungText";
      textCaptureStart = gt + 1;
    } else if (!selfClosing && tagName === "Line" && parent === "STContent" && curRoutine) {
      textCaptureTarget = "stLine";
      textCaptureStart = gt + 1;
    }
    if (!selfClosing) {
      stack.push(tagName);
    }
    pos = gt + 1;
  }
  const controllerTagByLower = new Map;
  for (const t of controllerTags) {
    controllerTagByLower.set(t.name.toLowerCase(), t);
  }
  const programTagByScopeAndLower = new Map;
  for (const p of [...programs, ...aois]) {
    const m = new Map;
    for (const t of p.tags)
      m.set(t.name.toLowerCase(), t);
    programTagByScopeAndLower.set(p.name.toLowerCase(), m);
  }
  const udtMemberDescByTypeLower = new Map;
  for (const dt of dataTypes) {
    const mm = new Map;
    for (const mem of dt.members) {
      if (mem.description)
        mm.set(mem.name.toLowerCase(), mem.description);
    }
    if (mm.size > 0)
      udtMemberDescByTypeLower.set(dt.name.toLowerCase(), mm);
  }
  const xrefHitsByLower = new Map;
  let routineCount = 0;
  let rllRoutineCount = 0;
  let nonRllRoutineCount = 0;
  let programRungCount = 0;
  let aoiRungCount = 0;
  let totalRungCount = 0;
  let programTagCount = 0;
  for (const p of programs) {
    programTagCount += p.tags.length;
  }
  for (const container of [...programs, ...aois]) {
    for (const routine of container.routines) {
      totalRungCount += routine.rungs.length;
      if (container.kind === "Program") {
        routineCount++;
        programRungCount += routine.rungs.length;
        if (routine.type.toUpperCase() === "RLL" && !routine.isEncrypted)
          rllRoutineCount++;
        else
          nonRllRoutineCount++;
      } else {
        aoiRungCount += routine.rungs.length;
      }
      if (routine.rungs.length === 0)
        continue;
      for (const rung of routine.rungs) {
        if (!rung.text)
          continue;
        const ast = parseRungMnemonic(rung.text);
        const refs = extractRungTagRefs(ast);
        for (const ref of refs) {
          const key = ref.baseTag.toLowerCase();
          let bucket = xrefHitsByLower.get(key);
          if (!bucket) {
            bucket = { displayBase: ref.baseTag, hits: [] };
            xrefHitsByLower.set(key, bucket);
          }
          bucket.hits.push({
            programName: container.name,
            programKind: container.kind,
            routineName: routine.name,
            rungNumber: rung.number,
            opcode: ref.opcode,
            access: ref.access,
            rawOperand: ref.rawOperand,
            baseTag: ref.baseTag
          });
        }
      }
    }
  }
  const xrefHitsByBaseTag = {};
  const xrefSummaries = [];
  for (const [lowerKey, bucket] of xrefHitsByLower.entries()) {
    xrefHitsByBaseTag[lowerKey] = bucket.hits;
    let writeCount = 0;
    let readCount = 0;
    let oteCount = 0;
    const oteLocations = new Set;
    for (const h of bucket.hits) {
      if (h.access === "write")
        writeCount++;
      else
        readCount++;
      if (h.opcode === "OTE" && h.programKind === "Program") {
        oteCount++;
        oteLocations.add(`${h.programName}/${h.routineName}#${h.rungNumber}:${h.rawOperand.toLowerCase()}`);
      }
    }
    const ctrlTag = controllerTagByLower.get(lowerKey);
    let foundTag = ctrlTag;
    let scopeLabel = ctrlTag ? "Controller" : bucket.displayBase.includes(":") ? "Hardware I/O" : "Implicit / I-O";
    if (!foundTag) {
      const matchingProgs = [];
      for (const p of programs) {
        const pt = programTagByScopeAndLower.get(p.name.toLowerCase())?.get(lowerKey);
        if (pt) {
          if (!foundTag)
            foundTag = pt;
          matchingProgs.push(p.name);
        }
      }
      if (matchingProgs.length === 1) {
        scopeLabel = matchingProgs[0];
      } else if (matchingProgs.length > 1) {
        scopeLabel = `${matchingProgs[0]} (+${matchingProgs.length - 1} progs)`;
      }
    }
    const operandOteCounts = new Map;
    if (oteCount >= 2) {
      for (const h of bucket.hits) {
        if (h.opcode === "OTE" && h.programKind === "Program") {
          const isLocalToHitProg = !ctrlTag && Boolean(programTagByScopeAndLower.get(h.programName.toLowerCase())?.has(lowerKey));
          const scopePrefix = isLocalToHitProg ? `prog:${h.programName.toLowerCase()}` : "ctrl";
          const opKey = `${scopePrefix}::${h.rawOperand.toLowerCase()}`;
          operandOteCounts.set(opKey, (operandOteCounts.get(opKey) || 0) + 1);
        }
      }
    }
    let multipleOteHazard = false;
    for (const c of operandOteCounts.values()) {
      if (c >= 2) {
        multipleOteHazard = true;
        break;
      }
    }
    xrefSummaries.push({
      baseTag: foundTag?.name || bucket.displayBase,
      dataType: foundTag?.dataType || (bucket.displayBase.includes(":") ? "HW_IO" : "Unresolved"),
      scope: scopeLabel,
      description: foundTag?.description || "",
      writeCount,
      readCount,
      totalCount: writeCount + readCount,
      multipleOteHazard
    });
  }
  xrefSummaries.sort((a, b) => b.totalCount - a.totalCount || a.baseTag.localeCompare(b.baseTag));
  function createTagDescriptionLookup(programScope) {
    const scopeMap = programScope ? programTagByScopeAndLower.get(programScope.toLowerCase()) : undefined;
    return {
      getDescription(tagPathOrBase) {
        const cleaned = tagPathOrBase.trim().replace(/^Program:[A-Za-z0-9_]+\./i, "");
        if (!cleaned)
          return;
        const lowerFull = cleaned.toLowerCase();
        const directProg = scopeMap?.get(lowerFull);
        if (directProg?.description)
          return directProg.description;
        const directCtrl = controllerTagByLower.get(lowerFull);
        if (directCtrl?.description)
          return directCtrl.description;
        const parts = cleaned.split(".");
        const firstSeg = parts[0].replace(/\[.*\]$/, "").toLowerCase();
        const baseTag = scopeMap?.get(firstSeg) || controllerTagByLower.get(firstSeg);
        if (!baseTag)
          return;
        if (parts.length >= 2 && baseTag.dataType) {
          const memberMap = udtMemberDescByTypeLower.get(baseTag.dataType.toLowerCase());
          if (memberMap) {
            for (let i = parts.length - 1;i >= 1; i--) {
              const segName = parts[i].replace(/\[.*\]$/, "").toLowerCase();
              const memDesc = memberMap.get(segName);
              if (memDesc) {
                return baseTag.description ? `${baseTag.description} — ${memDesc}` : memDesc;
              }
            }
          }
        }
        return baseTag.description || undefined;
      }
    };
  }
  function lookupXref(tagOrPath) {
    const trimmed = tagOrPath.trim();
    if (!trimmed)
      return [];
    const cleaned = trimmed.replace(/^Program:[A-Za-z0-9_]+\./i, "");
    const base = (extractBaseTagName(cleaned) || cleaned.split(/[.[\]]/)[0] || "").toLowerCase();
    const hits = xrefHitsByBaseTag[base] || [];
    if (cleaned.toLowerCase() !== base && (cleaned.includes(".") || cleaned.includes("["))) {
      const exactLower = cleaned.toLowerCase();
      const exactMatches = hits.filter((h) => h.rawOperand.toLowerCase() === exactLower || h.rawOperand.toLowerCase().startsWith(exactLower + ".") || h.rawOperand.toLowerCase().startsWith(exactLower + "["));
      if (exactMatches.length > 0)
        return exactMatches;
    }
    return hits;
  }
  const finishedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  return {
    controller,
    dataTypes,
    modules,
    controllerTags,
    programs,
    aois,
    xrefHitsByBaseTag,
    xrefSummaries,
    stats: {
      programCount: programs.length,
      aoiCount: aois.length,
      routineCount,
      rllRoutineCount,
      nonRllRoutineCount,
      programRungCount,
      aoiRungCount,
      totalRungCount,
      controllerTagCount: controllerTags.length,
      programTagCount,
      udtCount: dataTypes.length,
      moduleCount: modules.length,
      xrefTagCount: xrefSummaries.length
    },
    parseElapsedMs: Math.max(1, Math.round(finishedAt - startedAt)),
    createTagDescriptionLookup,
    lookupXref
  };
}

// ../runglens/src/core/ladder-svg.ts
function escSvg(raw) {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function wrapTagOperandLines(raw, maxCharsPerLine = 26, maxLines = 3) {
  const clean = raw.trim();
  if (!clean)
    return [];
  if (clean.length <= maxCharsPerLine)
    return [clean];
  const segments = [];
  let buf = "";
  for (let i = 0;i < clean.length; i++) {
    const ch = clean[i];
    if ((ch === "." || ch === "[") && buf.length > 0) {
      segments.push(buf);
      buf = ch;
    } else if ((ch === "_" || ch === ":" || ch === ",") && buf.length >= 6) {
      buf += ch;
      segments.push(buf);
      buf = "";
    } else {
      buf += ch;
    }
  }
  if (buf)
    segments.push(buf);
  const lines = [];
  let cur = "";
  for (const seg of segments) {
    if (!cur) {
      cur = seg;
      continue;
    }
    if (cur.length + seg.length <= maxCharsPerLine) {
      cur += seg;
    } else {
      lines.push(cur);
      cur = seg;
    }
  }
  if (cur)
    lines.push(cur);
  const normalized = [];
  for (const ln of lines) {
    if (ln.length <= maxCharsPerLine + 6) {
      normalized.push(ln);
    } else {
      for (let k = 0;k < ln.length; k += maxCharsPerLine) {
        normalized.push(ln.slice(k, k + maxCharsPerLine));
      }
    }
  }
  if (normalized.length <= maxLines)
    return normalized;
  const kept = normalized.slice(0, maxLines - 1);
  kept.push(normalized.slice(maxLines - 1).join(""));
  return kept;
}
function wrapDescriptionLines(desc, maxChars = 24, maxLines = 2) {
  const clean = desc.replace(/\s+/g, " ").trim();
  if (!clean)
    return [];
  const words = clean.split(" ");
  const lines = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars) {
      cur = next;
    } else {
      if (cur)
        lines.push(cur);
      cur = w.length > maxChars ? w.slice(0, maxChars - 1) + "…" : w;
      if (lines.length >= maxLines)
        break;
    }
  }
  if (cur && lines.length < maxLines)
    lines.push(cur);
  return lines;
}
var PARAM_LABELS = {
  EQU: ["Src A", "Src B"],
  NEQ: ["Src A", "Src B"],
  GRT: ["Src A", "Src B"],
  GEQ: ["Src A", "Src B"],
  LES: ["Src A", "Src B"],
  LEQ: ["Src A", "Src B"],
  LIM: ["Low", "Test", "High"],
  MOV: ["Source", "Dest"],
  COP: ["Source", "Dest", "Length"],
  CPS: ["Source", "Dest", "Length"],
  ADD: ["Src A", "Src B", "Dest"],
  SUB: ["Src A", "Src B", "Dest"],
  MUL: ["Src A", "Src B", "Dest"],
  DIV: ["Src A", "Src B", "Dest"],
  CPT: ["Dest", "Expr"],
  TON: ["Timer", "Preset", "Accum"],
  TOF: ["Timer", "Preset", "Accum"],
  RTO: ["Timer", "Preset", "Accum"],
  CTU: ["Counter", "Preset", "Accum"],
  CTD: ["Counter", "Preset", "Accum"],
  JSR: ["Routine", "In Par", "Ret Par"],
  CLR: ["Dest"],
  RES: ["Structure"]
};
function renderRungSvg(opts) {
  const ast = parseRungMnemonic(opts.rungText);
  const minTotalWidth = opts.minTotalWidth ?? 860;
  const highlightNorm = opts.highlightTag?.trim().toLowerCase() || "";
  function lookupDesc(rawOperand) {
    if (!opts.tagDescriptions)
      return "";
    const full = normalizeTagPath(rawOperand);
    const base = extractBaseTagName(rawOperand);
    return full && opts.tagDescriptions.getDescription(full) || base && opts.tagDescriptions.getDescription(base) || "";
  }
  function isHighlighted(rawOperand) {
    if (!highlightNorm)
      return false;
    const full = (normalizeTagPath(rawOperand) || "").toLowerCase();
    const base = (extractBaseTagName(rawOperand) || "").toLowerCase();
    return full === highlightNorm || base === highlightNorm;
  }
  function layoutInstruction(node) {
    const primaryArg = node.args[0] || "";
    const desc = primaryArg ? lookupDesc(primaryArg) : "";
    const descLines = wrapDescriptionLines(desc, 26, 2);
    const hitTag = normalizeTagPath(primaryArg) || extractBaseTagName(primaryArg) || "";
    const hiClass = isHighlighted(primaryArg) ? " rl-hi" : "";
    if (node.visualKind === "contact_no" || node.visualKind === "contact_nc" || node.visualKind === "oneshot" || node.visualKind === "coil" || node.visualKind === "coil_latch" || node.visualKind === "coil_unlatch" || node.visualKind === "short") {
      const tagLines = primaryArg ? wrapTagOperandLines(primaryArg, 26, 3) : [];
      const longestLineLen = Math.max(12, ...tagLines.map((l) => l.length), ...descLines.map((d) => Math.ceil(d.length * 0.88)));
      const width2 = node.visualKind === "short" ? 84 : Math.min(310, Math.max(134, Math.ceil(longestLineLen * 7.1 + 26)));
      const topTextSpace = 10 + descLines.length * 12 + Math.max(1, tagLines.length) * 12.5;
      const railY2 = Math.ceil(topTextSpace + 14);
      const height2 = railY2 + 24;
      return {
        width: width2,
        height: height2,
        railY: railY2,
        render(x, yTop) {
          const ry = yTop + railY2;
          const cx = x + width2 / 2;
          const parts = [];
          const tooltipText = desc ? `${node.opcode} ${primaryArg} — ${desc}` : `${node.opcode} ${primaryArg}`;
          const groupAttrs = hitTag ? `class="rl-node rl-tag-hit${hiClass}" data-tag="${escSvg(hitTag)}" tabindex="0" role="button" aria-label="${escSvg(tooltipText)}"` : `class="rl-node"`;
          parts.push(`<g ${groupAttrs}>`);
          if (primaryArg) {
            parts.push(`<title>${escSvg(tooltipText)}</title>`);
          }
          if (hitTag) {
            parts.push(`<rect class="rl-hit-bg" x="${x + 4}" y="${yTop + 2}" width="${width2 - 8}" height="${height2 - 6}" rx="3"/>`);
          }
          descLines.forEach((dl, idx) => {
            const dy = yTop + 12 + idx * 12;
            parts.push(`<text class="rl-desc" x="${cx}" y="${dy}" text-anchor="middle">${escSvg(dl)}</text>`);
          });
          if (tagLines.length > 0) {
            const baseTagY = yTop + 13 + descLines.length * 12;
            if (tagLines.length === 1) {
              parts.push(`<text class="rl-tag" x="${cx}" y="${baseTagY}" text-anchor="middle">${escSvg(tagLines[0])}</text>`);
            } else {
              const tspans = tagLines.map((tl, idx) => `<tspan x="${cx}" y="${baseTagY + idx * 12.5}">${escSvg(tl)}</tspan>`).join("");
              parts.push(`<text class="rl-tag" text-anchor="middle">${tspans}</text>`);
            }
          }
          if (node.visualKind === "short") {
            parts.push(`<line class="rl-wire" x1="${x}" y1="${ry}" x2="${x + width2}" y2="${ry}"/>`);
            parts.push(`<rect class="rl-badge-box" x="${cx - 22}" y="${ry - 9}" width="44" height="18" rx="2"/>`, `<text class="rl-opcode-sm" x="${cx}" y="${ry + 4}" text-anchor="middle">${escSvg(node.opcode)}</text>`);
          } else if (node.visualKind === "coil" || node.visualKind === "coil_latch" || node.visualKind === "coil_unlatch") {
            const gap = 13;
            parts.push(`<line class="rl-wire" x1="${x}" y1="${ry}" x2="${cx - gap}" y2="${ry}"/>`);
            parts.push(`<line class="rl-wire" x1="${cx + gap}" y1="${ry}" x2="${x + width2}" y2="${ry}"/>`);
            parts.push(`<path class="rl-sym-coil" d="M ${cx - 7} ${ry - 11} A 12 12 0 0 0 ${cx - 7} ${ry + 11}" fill="none"/>`, `<path class="rl-sym-coil" d="M ${cx + 7} ${ry - 11} A 12 12 0 0 1 ${cx + 7} ${ry + 11}" fill="none"/>`);
            const inner = node.visualKind === "coil_latch" ? "L" : node.visualKind === "coil_unlatch" ? "U" : "";
            if (inner) {
              parts.push(`<text class="rl-coil-letter" x="${cx}" y="${ry + 4}" text-anchor="middle">${inner}</text>`);
            }
          } else {
            const gap = node.visualKind === "oneshot" ? 20 : 8;
            parts.push(`<line class="rl-wire" x1="${x}" y1="${ry}" x2="${cx - gap}" y2="${ry}"/>`);
            parts.push(`<line class="rl-wire" x1="${cx + gap}" y1="${ry}" x2="${x + width2}" y2="${ry}"/>`);
            if (node.visualKind === "oneshot") {
              parts.push(`<rect class="rl-badge-box" x="${cx - 20}" y="${ry - 10}" width="40" height="20" rx="2"/>`, `<text class="rl-opcode-sm" x="${cx}" y="${ry + 4}" text-anchor="middle">${escSvg(node.opcode)}</text>`);
            } else {
              parts.push(`<line class="rl-sym-bar" x1="${cx - gap}" y1="${ry - 11}" x2="${cx - gap}" y2="${ry + 11}"/>`, `<line class="rl-sym-bar" x1="${cx + gap}" y1="${ry - 11}" x2="${cx + gap}" y2="${ry + 11}"/>`);
              if (node.visualKind === "contact_nc") {
                parts.push(`<line class="rl-sym-slash" x1="${cx - gap - 3}" y1="${ry + 9}" x2="${cx + gap + 3}" y2="${ry - 9}"/>`);
              }
            }
          }
          parts.push(`</g>`);
          return parts.join("");
        }
      };
    }
    const labels = PARAM_LABELS[node.opcode] || [];
    const displayArgs = node.args.length > 0 ? node.args : ["—"];
    const argWrappedRows = displayArgs.map((arg, idx) => {
      const lbl = labels[idx] || `Arg ${idx + 1}`;
      const lines = wrapTagOperandLines(arg, 34, 3);
      return { arg, lbl, lines: lines.length > 0 ? lines : [arg] };
    });
    const maxArgLineChars = Math.max(16, ...argWrappedRows.flatMap((row) => row.lines.map((ln) => row.lbl.length + ln.length + 3)));
    const boxW = Math.min(372, Math.max(156, Math.ceil(maxArgLineChars * 6.6 + 22)));
    const width = boxW + 28;
    const headerH = 22;
    const lineStepH = 13.5;
    const totalArgHeight = argWrappedRows.reduce((acc, r) => acc + Math.max(18, r.lines.length * lineStepH + 5), 0);
    const boxH = Math.ceil(headerH + totalArgHeight + 8);
    const topPad = descLines.length > 0 ? 6 + descLines.length * 12 : 8;
    const railY = topPad + 11;
    const height = topPad + boxH + 10;
    return {
      width,
      height,
      railY,
      render(x, yTop) {
        const bx = x + 14;
        const by = yTop + topPad;
        const ry = yTop + railY;
        const parts = [`<g class="rl-node rl-box-group">`];
        parts.push(`<line class="rl-wire" x1="${x}" y1="${ry}" x2="${bx}" y2="${ry}"/>`);
        parts.push(`<line class="rl-wire" x1="${bx + boxW}" y1="${ry}" x2="${x + width}" y2="${ry}"/>`);
        descLines.forEach((dl, idx) => {
          parts.push(`<text class="rl-desc" x="${bx + boxW / 2}" y="${yTop + 11 + idx * 12}" text-anchor="middle">${escSvg(dl)}</text>`);
        });
        const isComp = node.visualKind === "compare";
        parts.push(`<rect class="rl-fn-box${isComp ? " rl-fn-compare" : ""}" x="${bx}" y="${by}" width="${boxW}" height="${boxH}" rx="2"/>`, `<rect class="rl-fn-hdr${isComp ? " rl-fn-hdr-compare" : ""}" x="${bx}" y="${by}" width="${boxW}" height="${headerH}" rx="2"/>`, `<line class="rl-fn-sep" x1="${bx}" y1="${by + headerH}" x2="${bx + boxW}" y2="${by + headerH}"/>`, `<text class="rl-fn-title" x="${bx + 8}" y="${by + 15}">${escSvg(node.opcode)}</text>`);
        let curRowTop = by + headerH + 3;
        for (const row of argWrappedRows) {
          const rowH = Math.max(18, row.lines.length * lineStepH + 5);
          const firstBaseline = curRowTop + 12;
          const argHit = normalizeTagPath(row.arg) || extractBaseTagName(row.arg) || "";
          const hi = isHighlighted(row.arg) ? " rl-hi" : "";
          const argDesc = argHit ? lookupDesc(row.arg) : "";
          const tip = argDesc ? `${row.lbl}: ${row.arg} — ${argDesc}` : `${row.lbl}: ${row.arg}`;
          const valMarkup = row.lines.length === 1 ? `<text class="rl-fn-val" x="${bx + boxW - 8}" y="${firstBaseline}" text-anchor="end">${escSvg(row.lines[0])}</text>` : `<text class="rl-fn-val" text-anchor="end">${row.lines.map((ln, lIdx) => `<tspan x="${bx + boxW - 8}" y="${firstBaseline + lIdx * lineStepH}">${escSvg(ln)}</tspan>`).join("")}</text>`;
          if (argHit && node.opcode !== "JSR") {
            parts.push(`<g class="rl-tag-hit${hi}" data-tag="${escSvg(argHit)}" tabindex="0" role="button" aria-label="${escSvg(tip)}">`, `<title>${escSvg(tip)}</title>`, `<rect class="rl-hit-bg" x="${bx + 2}" y="${curRowTop}" width="${boxW - 4}" height="${rowH - 1}" rx="2"/>`, `<text class="rl-fn-lbl" x="${bx + 8}" y="${firstBaseline}">${escSvg(row.lbl)}</text>`, valMarkup, `</g>`);
          } else {
            parts.push(`<text class="rl-fn-lbl" x="${bx + 8}" y="${firstBaseline}">${escSvg(row.lbl)}</text>`, valMarkup);
          }
          curRowTop += rowH;
        }
        parts.push(`</g>`);
        return parts.join("");
      }
    };
  }
  function layoutBranch(branch) {
    const legBoxes = branch.legs.map((leg) => layoutSeries(leg, false));
    const innerMaxW = Math.max(90, ...legBoxes.map((b) => b.width));
    const padX = 16;
    const legGapY = 8;
    const width = innerMaxW + padX * 2;
    let curY = 0;
    const legOffsetsY = [];
    legBoxes.forEach((lb, idx) => {
      legOffsetsY.push(curY);
      curY += lb.height + (idx < legBoxes.length - 1 ? legGapY : 0);
    });
    const firstRailY = legOffsetsY[0] + legBoxes[0].railY;
    const lastRailY = legOffsetsY[legBoxes.length - 1] + legBoxes[legBoxes.length - 1].railY;
    const height = Math.max(curY, lastRailY + 12);
    return {
      width,
      height,
      railY: firstRailY,
      render(x, yTop) {
        const leftForkX = x + padX;
        const rightJoinX = x + width - padX;
        const topRailAbs = yTop + firstRailY;
        const botRailAbs = yTop + lastRailY;
        const out = [`<g class="rl-branch">`];
        out.push(`<line class="rl-wire" x1="${x}" y1="${topRailAbs}" x2="${leftForkX}" y2="${topRailAbs}"/>`);
        out.push(`<line class="rl-wire" x1="${rightJoinX}" y1="${topRailAbs}" x2="${x + width}" y2="${topRailAbs}"/>`);
        if (legBoxes.length > 1) {
          out.push(`<line class="rl-wire" x1="${leftForkX}" y1="${topRailAbs}" x2="${leftForkX}" y2="${botRailAbs}"/>`);
          out.push(`<line class="rl-wire" x1="${rightJoinX}" y1="${topRailAbs}" x2="${rightJoinX}" y2="${botRailAbs}"/>`);
        }
        legBoxes.forEach((lb, idx) => {
          const ly = yTop + legOffsetsY[idx];
          const lRail = ly + lb.railY;
          out.push(lb.render(leftForkX, ly));
          if (lb.width < innerMaxW) {
            out.push(`<line class="rl-wire" x1="${leftForkX + lb.width}" y1="${lRail}" x2="${rightJoinX}" y2="${lRail}"/>`);
          }
        });
        out.push(`</g>`);
        return out.join("");
      }
    };
  }
  function layoutNode(node) {
    if (node.kind === "instruction")
      return layoutInstruction(node);
    if (node.kind === "branch")
      return layoutBranch(node);
    return layoutSeries(node, false);
  }
  function layoutSeries(series, isTopLevel) {
    if (series.items.length === 0) {
      return {
        width: 120,
        height: 52,
        railY: 26,
        render(x, yTop) {
          return `<line class="rl-wire" x1="${x}" y1="${yTop + 26}" x2="${x + 120}" y2="${yTop + 26}"/>`;
        }
      };
    }
    let splitIdx = series.items.length;
    if (isTopLevel && series.items.length > 1) {
      while (splitIdx > 0) {
        const prev = series.items[splitIdx - 1];
        if (prev.kind === "instruction" && prev.isOutput) {
          splitIdx--;
        } else {
          break;
        }
      }
    }
    const boxes = series.items.map(layoutNode);
    const maxRailY = Math.max(...boxes.map((b) => b.railY));
    const maxBelow = Math.max(...boxes.map((b) => b.height - b.railY));
    const height = maxRailY + maxBelow;
    const naturalWidth = boxes.reduce((acc, b) => acc + b.width, 0);
    const leftMargin = isTopLevel ? 54 : 0;
    const rightMargin = isTopLevel ? 18 : 0;
    const innerTargetW = isTopLevel ? Math.max(naturalWidth + 32, minTotalWidth - leftMargin - rightMargin) : naturalWidth;
    const gapStretch = isTopLevel ? Math.max(0, innerTargetW - naturalWidth) : 0;
    return {
      width: innerTargetW,
      height,
      railY: maxRailY,
      render(x, yTop) {
        const ry = yTop + maxRailY;
        const out = [];
        let curX = x;
        boxes.forEach((b, idx) => {
          if (isTopLevel && idx === splitIdx && gapStretch > 0) {
            out.push(`<line class="rl-wire" x1="${curX}" y1="${ry}" x2="${curX + gapStretch}" y2="${ry}"/>`);
            curX += gapStretch;
          }
          out.push(b.render(curX, ry - b.railY));
          curX += b.width;
        });
        if (isTopLevel && splitIdx === boxes.length && gapStretch > 0) {
          out.push(`<line class="rl-wire" x1="${curX}" y1="${ry}" x2="${curX + gapStretch}" y2="${ry}"/>`);
        }
        return out.join("");
      }
    };
  }
  const commentLines = opts.rungComment ? wrapDescriptionLines(opts.rungComment, 96, 5) : [];
  const commentBannerH = commentLines.length > 0 ? commentLines.length * 16 + 16 : 0;
  const topBox = layoutSeries(ast, true);
  const leftRailX = 52;
  const rightRailX = leftRailX + topBox.width;
  const totalW = rightRailX + 16;
  const totalH = commentBannerH + topBox.height + 16;
  const rungLabel = String(opts.rungNumber).padStart(4, "0");
  const EMBEDDED_SVG_STYLE = `<style>
    .rl-power-rail { stroke: #121C26; stroke-width: 2.6; }
    .rl-wire { stroke: #1E3A5F; stroke-width: 1.65; stroke-linecap: square; }
    .rl-sym-bar { stroke: #0057B8; stroke-width: 2.3; stroke-linecap: round; }
    .rl-sym-slash { stroke: #0057B8; stroke-width: 1.9; stroke-linecap: round; }
    .rl-sym-coil { stroke: #0057B8; stroke-width: 2.2; fill: none; stroke-linecap: round; }
    .rl-hit-bg { fill: transparent; stroke: transparent; stroke-width: 1.2; }
    .rl-tag-hit { cursor: pointer; outline: none; }
    .rl-tag-hit:hover .rl-hit-bg, .rl-tag-hit:focus .rl-hit-bg, .rl-tag-hit:focus-visible .rl-hit-bg { fill: #EBF3FC; stroke: #0057B8; stroke-width: 1.6; }
    .rl-fn-box { fill: #FFFFFF; stroke: #243B53; stroke-width: 1.5; }
    .rl-fn-compare { stroke: #0057B8; }
    .rl-fn-hdr { fill: #121C26; stroke: none; }
    .rl-fn-hdr-compare { fill: #0057B8; }
    .rl-fn-sep { stroke: #243B53; stroke-width: 1.2; }
    .rl-badge-box { fill: #EEF4FA; stroke: #0057B8; stroke-width: 1.4; }
    .rl-comment-bg { fill: #F2F7FB; stroke: #B8C9DA; stroke-width: 1; }
    .rl-comment-txt { fill: #2E4358; font-family: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 11.5px; font-style: italic; }
    .rl-desc { fill: #455668; font-family: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 10px; }
    .rl-tag { fill: #121C26; font-family: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10.5px; font-weight: 600; }
    .rl-opcode-sm { fill: #00428F; font-family: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10.5px; font-weight: 700; }
    .rl-coil-letter { fill: #0057B8; font-family: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; font-weight: 700; }
    .rl-fn-title { fill: #FFFFFF; font-family: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; font-weight: 700; }
    .rl-fn-lbl { fill: #52657A; font-family: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 10.5px; }
    .rl-fn-val { fill: #121C26; font-family: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10.5px; font-weight: 600; }
    .rl-rung-num { fill: #52657A; font-family: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; font-weight: 700; }
    .rl-hi .rl-hit-bg { fill: #FFF5EC; stroke: #C85A00; stroke-width: 1.7; }
    .rl-hi .rl-sym-bar, .rl-hi .rl-sym-slash, .rl-hi .rl-sym-coil { stroke: #C85A00; }
    .rl-hi .rl-tag, .rl-hi .rl-fn-val, .rl-hi .rl-coil-letter { fill: #C85A00; }
  </style>`;
  const svgParts = [
    `<svg class="rl-rung-svg rl-ladder-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" data-rung="${opts.rungNumber}">`,
    EMBEDDED_SVG_STYLE
  ];
  if (commentBannerH > 0) {
    svgParts.push(`<rect class="rl-comment-bg" x="${leftRailX + 4}" y="4" width="${topBox.width - 8}" height="${commentBannerH - 6}" rx="2"/>`);
    commentLines.forEach((cl, idx) => {
      svgParts.push(`<text class="rl-comment-txt" x="${leftRailX + 12}" y="${18 + idx * 16}">${escSvg(cl)}</text>`);
    });
  }
  const yOffset = commentBannerH + 8;
  svgParts.push(`<text class="rl-rung-num" x="26" y="${yOffset + topBox.railY + 4}" text-anchor="middle">${rungLabel}</text>`, `<line class="rl-power-rail" x1="${leftRailX}" y1="0" x2="${leftRailX}" y2="${totalH}"/>`, `<line class="rl-power-rail" x1="${rightRailX}" y1="0" x2="${rightRailX}" y2="${totalH}"/>`, topBox.render(leftRailX, yOffset), `</svg>`);
  return svgParts.join("");
}

// ../runglens/src/core/sample-brewery-l5x.ts
var SAMPLE_BREWERY_L5X = `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetName="PLC100_Mashing" TargetType="Controller" ContainsContext="false" ExportDate="Wed Dec 09 15:17:28 2026" ExportOptions="NoRawData L5KData DecoratedData ForceProtectedEncoding AllProjDocTrans">
  <Controller Use="Target" Name="PLC100_Mashing" ProcessorType="1756-L83ES" MajorRev="35" MinorRev="11" ProjectCreationDate="Sat Jul 06 06:21:18 2024" LastModifiedDate="Fri Jul 25 03:28:47 2025" SFCExecutionControl="CurrentActive" SFCRestartPosition="MostRecent" SFCLastScan="DontScan" ProjectSN="16#0144_5566" MatchProjectToController="false" CanUseRPIFromProducer="false" InhibitAutomaticFirmwareUpdate="0" PassThroughConfiguration="EnabledWithAppend" DownloadProjectDocumentationAndExtendedProperties="true" DownloadProjectCustomProperties="true" ReportMinorOverflow="false" AutoDiagsEnabled="false" WebServerEnabled="false">
    <DataTypes>
      <DataType Name="STRING_20" Family="StringFamily" Class="User">
        <Members>
          <Member Name="LEN" DataType="DINT" Dimension="0" Radix="Decimal" Hidden="false" ExternalAccess="Read/Write"/>
          <Member Name="DATA" DataType="SINT" Dimension="20" Radix="ASCII" Hidden="false" ExternalAccess="Read/Write"/>
        </Members>
      </DataType>
      <DataType Name="Milling_Silos" Family="NoFamily" Class="User">
        <Members>
          <Member Name="SIL_110_Mode" DataType="INT" Dimension="0" Radix="Decimal" Hidden="false" ExternalAccess="Read/Write">
            <Description>
Operation Mode for SIL-110/SIL-125: 0 = Out of Service, 1 = Top Off Mode, 2 = Runout Mode, 3 = Scaled Grain Mode
</Description>
          </Member>
          <Member Name="SIL_115_Mode" DataType="INT" Dimension="0" Radix="Decimal" Hidden="false" ExternalAccess="Read/Write">
            <Description>
Operation Mode for SIL-115/SIL-135: 0 = Out of Service, 1 = Top Off Mode, 2 = Runout Mode, 3 = Scaled Grain Mode
</Description>
          </Member>
          <Member Name="SIL_120_Mode" DataType="INT" Dimension="0" Radix="Decimal" Hidden="false" ExternalAccess="Read/Write">
            <Description>
Operation Mode for SIL-120/SIL-145: 0 = Out of Service, 1 = Top Off Mode, 2 = Runout Mode, 3 = Scaled Grain Mode
</Description>
          </Member>
        </Members>
      </DataType>
      <DataType Name="DescList" Family="NoFamily" Class="User">
        <Description>
Code / Description List Entry
</Description>
        <Members>
          <Member Name="Code" DataType="DINT" Dimension="0" Radix="Decimal" Hidden="false" ExternalAccess="Read/Write">
            <Description>
Code for which to look up Description
</Description>
          </Member>
          <Member Name="Desc" DataType="STRING_40" Dimension="0" Radix="NullType" Hidden="false" ExternalAccess="Read/Write">
            <Description>
Description for given Code
</Description>
          </Member>
        </Members>
      </DataType>
      <DataType Name="STRING_40" Family="StringFamily" Class="User">
        <Members>
          <Member Name="LEN" DataType="DINT" Dimension="0" Radix="Decimal" Hidden="false" ExternalAccess="Read/Write"/>
          <Member Name="DATA" DataType="SINT" Dimension="40" Radix="ASCII" Hidden="false" ExternalAccess="Read/Write"/>
        </Members>
      </DataType>
      <DataType Name="PLCCOMS" Family="NoFamily" Class="User">
        <Members>
          <Member Name="ZZZZZZZZZZPLCCOMS0" DataType="SINT" Dimension="0" Radix="Decimal" Hidden="true" ExternalAccess="Read/Write"/>
          <Member Name="PLC_Online" DataType="BIT" Dimension="0" Radix="Decimal" Hidden="false" Target="ZZZZZZZZZZPLCCOMS0" BitNumber="0" ExternalAccess="Read/Write"/>
          <Member Name="PLC_Connection_Faulted" DataType="BIT" Dimension="0" Radix="Decimal" Hidden="false" Target="ZZZZZZZZZZPLCCOMS0" BitNumber="1" ExternalAccess="Read/Write"/>
        </Members>
      </DataType>
      <DataType Name="Mash_To_Fermenter_Data" Family="NoFamily" Class="User">
        <Members>
          <Member Name="BatchID" DataType="STRING" Dimension="0" Radix="NullType" Hidden="false" ExternalAccess="Read/Write"/>
          <Member Name="CookIndex" DataType="INT" Dimension="0" Radix="Decimal" Hidden="false" ExternalAccess="Read/Write"/>
          <Member Name="Fermenter" DataType="INT" Dimension="0" Radix="Decimal" Hidden="false" ExternalAccess="Read/Write"/>
        </Members>
      </DataType>
    </DataTypes>
    <Modules>
      <Module CatalogNumber="RHINOBP-DRIVE-PERIPHERAL-MODULE" Vendor="1" ProductType="0" ProductCode="28" Major="4" Minor="1" ParentModule="XFV_080" ParentModPortId="1" Inhibited="false" MajorFault="false"><Ports>
<Port Id="2" Address="1" Type="RhinoBP" Upstream="true"/>
</Ports>
</Module>
      <Module CatalogNumber="RHINOBP-DRIVE-PERIPHERAL-MODULE" Vendor="1" ProductType="0" ProductCode="28" Major="1" Minor="1" ParentModule="PMP_2020_2021" ParentModPortId="1" Inhibited="false" MajorFault="false"><Ports>
<Port Id="2" Address="13" Type="RhinoBP" Upstream="true"/>
</Ports>
</Module>
      <Module CatalogNumber="RHINOBP-DRIVE-PERIPHERAL-MODULE" Vendor="1" ProductType="0" ProductCode="28" Major="4" Minor="1" ParentModule="CONV_140" ParentModPortId="1" Inhibited="false" MajorFault="false"><Ports>
<Port Id="2" Address="1" Type="RhinoBP" Upstream="true"/>
</Ports>
</Module>
      <Module Name="AGI_2014" CatalogNumber="CIP-1-150-9" Vendor="1" ProductType="150" ProductCode="9" Major="7" Minor="1" ParentModule="PLC100_EN4TR" ParentModPortId="2" Inhibited="false" MajorFault="false">
        <Ports/>
      </Module>
      <Module Name="CONV_155" CatalogNumber="CIP-1-150-9" Vendor="1" ProductType="150" ProductCode="9" Major="7" Minor="1" ParentModule="PLC100_EN4TR" ParentModPortId="2" Inhibited="false" MajorFault="false">
        <Ports/>
      </Module>
      <Module Name="DO_ECP101_B_1" CatalogNumber="5094-OB16/A" Vendor="1" ProductType="7" ProductCode="399" Major="2" Minor="1" ParentModule="ENET_ECP101_B_0" ParentModPortId="1" Inhibited="false" MajorFault="false"><Ports>
<Port Id="1" Address="1" Type="5094" Upstream="true"/>
</Ports>
</Module>
      <Module Name="Local" CatalogNumber="1756-L83ES" Vendor="1" ProductType="14" ProductCode="213" Major="35" Minor="11" ParentModule="Local" ParentModPortId="1" Inhibited="false" MajorFault="true">
        <Ports/>
      </Module>
      <Module Name="DO_ECP102_B_6" CatalogNumber="CIP-1-7-401" Vendor="1" ProductType="7" ProductCode="401" Major="2" Minor="1" ParentModule="ENET_ECP102_B_0" ParentModPortId="1" Inhibited="false" MajorFault="false">
        <Ports/>
      </Module>
      <Module Name="AI_ECP100_C_3" CatalogNumber="CIP-1-115-322" Vendor="1" ProductType="115" ProductCode="322" Major="3" Minor="1" ParentModule="ENET_ECP100_C_0" ParentModPortId="1" Inhibited="false" MajorFault="false">
        <Ports/>
      </Module>
      <Module CatalogNumber="RHINOBP-DRIVE-PERIPHERAL-MODULE" Vendor="1" ProductType="0" ProductCode="28" Major="2" Minor="7" ParentModule="PMP_2020_2021" ParentModPortId="1" Inhibited="false" MajorFault="false"><Ports>
<Port Id="2" Address="3" Type="RhinoBP" Upstream="true"/>
</Ports>
</Module>
    </Modules>
    <Tags>
      <Tag Name="SV_0401" TagType="Base" DataType="Discrete_Valve" Radix="NullType" ExternalAccess="Read/Write">
        <Description>
SILO #4 GATE #1
</Description>
      </Tag>
      <Tag Name="Receiving" TagType="Base" DataType="Area_Program" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="CONV_015" TagType="Base" DataType="PF755_VFD_E_ENET" Radix="NullType" ExternalAccess="Read/Write">
        <Description>
CONV_015 Recieving Elevator Leg
</Description>
      </Tag>
      <Tag Name="TCV_2015A_PID_CurrentMins" TagType="Base" DataType="REAL" Radix="Float" ExternalAccess="Read/Write">
        <Description>
Aliased to PID.MINS
</Description>
      </Tag>
      <Tag Name="TCV_2025A_PID_CurrentMinCV" TagType="Base" DataType="REAL" Radix="Float" ExternalAccess="Read/Write">
        <Description>
Aliased to PID.MINCV= Min Aliased to PID.MAXCV = max CV value (corresponding to 0%)
</Description>
      </Tag>
      <Tag Name="TCV_2015B_PID_CurrentMaxs" TagType="Base" DataType="REAL" Radix="Float" ExternalAccess="Read/Write">
        <Description>
Aliased to TCV_2015B.PID.MAXS
</Description>
      </Tag>
      <Tag Name="TCV_2025B_PID_CurrentPVDB" TagType="Base" DataType="REAL" Radix="Float" ExternalAccess="Read/Write">
        <Description>
Aliased to PID.PVDB = PV Alarm deadband in Scaled PV units
</Description>
      </Tag>
      <Tag Name="TCV_2015B_PID_CurrentMaxCV" TagType="Base" DataType="REAL" Radix="Float" ExternalAccess="Read/Write">
        <Description>
Aliased to PID.MAXCV = max CV value (corresponding to 100%)
</Description>
      </Tag>
      <Tag Name="TCV_2015B_PID_CurrentPVL" TagType="Base" DataType="REAL" Radix="Float" ExternalAccess="Read/Write">
        <Description>
Aliased to PID.PVL = PV Alarm low
</Description>
      </Tag>
      <Tag Name="TCV_2015A_PID_CurrentMaxCV" TagType="Base" DataType="REAL" Radix="Float" ExternalAccess="Read/Write">
        <Description>
Aliased to PID.MAXCV = max CV value (corresponding to 100%)
</Description>
      </Tag>
      <Tag Name="Cooker1_Drop_EarlyPermissive" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_EarlyDrop_Enable" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker2_EarlyDrop_Enable" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker2_Drop_EarlyPermissive" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker2_HeatOffset" TagType="Base" DataType="DINT" Radix="Decimal" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker2_OffsetActual" TagType="Base" DataType="REAL" Radix="Float" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_Recipe_Trigger" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write">
        <Description>
Trigger Tag to be used by MES to Load the next cook recipe
</Description>
      </Tag>
      <Tag Name="Cooker2_Recipe_Trigger" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write">
        <Description>
Trigger tag to be used by MES to load next recipe
</Description>
      </Tag>
      <Tag Name="Cooker2_Steam_Step_Conf_Needed" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write" Dimensions="64"/>
      <Tag Name="Cooker1_Steam_Step_OK" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write" Dimensions="64"/>
      <Tag Name="MashCooler" TagType="Base" DataType="Program_MashCooler" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_Recipe" TagType="Base" DataType="Recipe" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker2_Recipe" TagType="Base" DataType="Recipe" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker" TagType="Base" DataType="Program_Cooker" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_Actual" TagType="Base" DataType="Cook_Actuals" Radix="NullType" ExternalAccess="Read/Write" Dimensions="37"/>
      <Tag Name="Temp_Cooker_1_Next_Recipe" TagType="Base" DataType="Recipe" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Temp_Cooker_2_Next_Recipe" TagType="Base" DataType="Recipe" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_Steam_Step_Conf_Needed" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write" Dimensions="64"/>
      <Tag Name="Cooker2_Actual" TagType="Base" DataType="Cook_Actuals" Radix="NullType" ExternalAccess="Read/Write" Dimensions="37"/>
      <Tag Name="Cooker1" TagType="Base" DataType="Program_Cooker" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker2" TagType="Base" DataType="Program_Cooker" Radix="NullType" ExternalAccess="Read/Write">
        <Description>
Cooker2 Wheat drop runOut Sequence
</Description>
      </Tag>
      <Tag Name="MashCooler_Steam" TagType="Base" DataType="Program_AreaName" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_Grain_Additions" TagType="Base" DataType="Grain_Addition_Averages" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker2_Steam_Step_OK" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write" Dimensions="64"/>
      <Tag Name="MashWater" TagType="Base" DataType="Program_AreaName" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker2_Last_Recipe" TagType="Base" DataType="Recipe" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_Last_Recipe" TagType="Base" DataType="Recipe" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_Parameters" TagType="Base" DataType="RecipeParameters" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker2_Parameters" TagType="Base" DataType="RecipeParameters" Radix="NullType" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_HeatHold_Enabled" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_HeatHold_Enabled01" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_HeatHold_Enabled03" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_HeatHold_Enabled02" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker1_HeatHold_Enabled04" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write"/>
      <Tag Name="Cooker02_Malt_Weight_OverSP" TagType="Base" DataType="REAL" Radix="Float" ExternalAccess="Read/Write"/>
    </Tags>
    <Programs>
      <Program Name="MashCooler_AutoLogic" TestEdits="false" MainRoutineName="MainRoutine" Disabled="false" UseAsFolder="false">
        <Tags>
          <Tag Name="TOT_01" TagType="Base" DataType="TOTALIZER" Radix="NullType" ExternalAccess="Read/Write">
            <Description>
This step needs to be evaluated for necessity... we can likely remove but need to validate no alterior affects

Patrick Mannion
</Description>
          </Tag>
          <Tag Name="PIDE_01" TagType="Base" DataType="PID_ENHANCED" Radix="NullType" ExternalAccess="Read/Write">
            <Description>
This step needs to be evaluated for necessity... we can likely remove but need to validate no alterior affects

Patrick Mannion
</Description>
          </Tag>
        </Tags>
        <Routines>
          <Routine Name="_04_HMI" Type="RLL">
            <RLLContent>
              <Rung Number="0" Type="N">
                <Comment>Step 3:
Spare Step Now
</Comment>
                <Text>XIC(MashCooler.BIT_Logic[0].6)OTE(MashCooler.STATUS_BIT_HMI[0].13);</Text>
              </Rung>
              <Rung Number="1" Type="N">
                <Text>XIC(MashCooler.BIT_Logic[0].0)XIO(MashCooler.BIT_Logic[0].2)XIO(MashCooler.BIT_Logic[0].8)OTE(MashCooler.BIT_HMI[0].15);</Text>
              </Rung>
              <Rung Number="2" Type="N">
                <Text>XIC(MashCooler.BIT_Logic[0].2)OTE(MashCooler.BIT_HMI[0].16);</Text>
              </Rung>
              <Rung Number="3" Type="N">
                <Text>XIC(MashCooler.BIT_Logic[0].4)OTE(MashCooler.BIT_HMI[0].17);</Text>
              </Rung>
              <Rung Number="4" Type="N">
                <Text>XIC(MashCooler.BIT_Logic[0].0)XIC(MashCooler.BIT_Logic[0].2)OTE(MashCooler.BIT_HMI[0].18);</Text>
              </Rung>
              <Rung Number="5" Type="N">
                <Text>XIC(MashCooler.BIT_Logic[0].2)EQU(MashCooler.Index,5)OTE(MashCooler.BIT_HMI[0].10);</Text>
              </Rung>
              <Rung Number="6" Type="N">
                <Text>GRT(FIT_2038:I1.Process_variables_Totalizer_value_1,0)OTE(MashCooler.BIT_HMI[0].12);</Text>
              </Rung>
              <Rung Number="7" Type="N">
                <Text>GRT(FIT_2038:I1.Process_variables_Totalizer_value_2,0)OTE(MashCooler.BIT_HMI[0].20);</Text>
              </Rung>
              <Rung Number="8" Type="N">
                <Text>XIO(MashCooler.BIT_Logic[0].2)GRT(MashCooler.CTR_Logic[0].ACC,0)OTE(MashCooler.BIT_HMI[0].14);</Text>
              </Rung>
              <Rung Number="9" Type="N">
                <Text>XIC(MashCooler_Steam.BIT_Logic[0].6)OTE(MashCooler_Steam.STATUS_BIT_HMI[0].13);</Text>
              </Rung>
              <Rung Number="10" Type="N">
                <Text>XIC(MashCooler_Steam.BIT_Logic[0].0)XIO(MashCooler_Steam.BIT_Logic[0].2)XIO(MashCooler_Steam.BIT_Logic[0].8)OTE(MashCooler_Steam.BIT_HMI[0].15);</Text>
              </Rung>
              <Rung Number="11" Type="N">
                <Text>XIC(MashCooler_Steam.BIT_Logic[0].2)OTE(MashCooler_Steam.BIT_HMI[0].16);</Text>
              </Rung>
              <Rung Number="12" Type="N">
                <Text>XIC(MashCooler_Steam.BIT_Logic[0].4)OTE(MashCooler_Steam.BIT_HMI[0].17);</Text>
              </Rung>
              <Rung Number="13" Type="N">
                <Text>XIC(MashCooler_Steam.BIT_Logic[0].0)XIC(MashCooler_Steam.BIT_Logic[0].2)OTE(MashCooler_Steam.BIT_HMI[0].18);</Text>
              </Rung>
              <Rung Number="14" Type="N">
                <Text>MOV(MashCooler_Steam.SP_HMI[0],MashCooler_Steam.SP_Logic[0]);</Text>
              </Rung>
              <Rung Number="15" Type="N">
                <Text>MUL(MashCooler_Steam.SP_HMI[1],60000,MashCooler_Steam.SP_Logic[2]);</Text>
              </Rung>
              <Rung Number="16" Type="N">
                <Text>[XIO(MashCooler.BIT_Logic[0].2) MOV(0,MashCooler.BIT_HMI[5]) ,XIC(MashCooler.BIT_Logic[0].2) [EQU(MashCooler.Index,12) ,XIC(MashCooler.BIT_HMI[0].19) ] MOV(FIT_2038:I1.Process_variables_Totalizer_value_2,MashCooler.BIT_HMI[5]) ];</Text>
              </Rung>
              <Rung Number="17" Type="N">
                <Text>MOV(Fermenter_Filling_Current_Recipe,Produced_To_Fermentation.String[3]);</Text>
              </Rung>
              <Rung Number="18" Type="N">
                <Text>XIC(MashCooler.BIT_Logic[0].2)EQU(MashCooler.Index,5)EQU(MashCooler.STATUS_HMI[0],3)XIC(MashCooler.BIT_Logic[1].3)MOV(Consumed_From_Fermentation.Word[1],MashCooler.STATUS_HMI[1]);</Text>
              </Rung>
              <Rung Number="19" Type="N">
                <Text>XIC(MashCooler.BIT_HMI[0].22)OTE(MashCooler.BIT_Logic[0].22);</Text>
              </Rung>
            </RLLContent>
          </Routine>
          <Routine Name="MainRoutine" Type="RLL">
            <RLLContent>
              <Rung Number="0" Type="N">
                <Comment>Step 3:
Spare Step Now
</Comment>
                <Text>JSR(_01_Alarm_Logic,0);</Text>
              </Rung>
              <Rung Number="1" Type="N">
                <Text>JSR(_02_Enable_Logic,0);</Text>
              </Rung>
              <Rung Number="2" Type="N">
                <Text>JSR(_03_Control_Logic,0);</Text>
              </Rung>
              <Rung Number="3" Type="N">
                <Text>JSR(_03_Steam_Control_Logic,0);</Text>
              </Rung>
              <Rung Number="4" Type="N">
                <Text>JSR(_04_HMI,0);</Text>
              </Rung>
              <Rung Number="5" Type="N">
                <Text>JSR(_05_Analog_Input,0);</Text>
              </Rung>
              <Rung Number="6" Type="N">
                <Text>JSR(_06_Digital_Inputs,0);</Text>
              </Rung>
            </RLLContent>
          </Routine>
          <Routine Name="Test_PIDE" Type="FBD"/>
        </Routines>
      </Program>
      <Program Name="Cooker_1_AutoLogic" TestEdits="false" MainRoutineName="MainRoutine" Disabled="false" UseAsFolder="false">
        <Tags>
          <Tag Name="REH_0802001" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write">
            <Description>
Step 2 needs a confirmation from the HMI. Latching BIT_Logic[0].7 will have the confirmation popup appear as soon as it enters the step needing a confirmation but it won't go to the next step until it's confirmed and all the variables have been met
</Description>
          </Tag>
          <Tag Name="REH_0802002" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write">
            <Description>
Step 2 needs a confirmation from the HMI. Latching BIT_Logic[0].7 will have the confirmation popup appear as soon as it enters the step needing a confirmation but it won't go to the next step until it's confirmed and all the variables have been met
</Description>
          </Tag>
          <Tag Name="REH0802004" TagType="Base" DataType="BOOL" Radix="Decimal" ExternalAccess="Read/Write">
            <Description>
Step 2 needs a confirmation from the HMI. Latching BIT_Logic[0].7 will have the confirmation popup appear as soon as it enters the step needing a confirmation but it won't go to the next step until it's confirmed and all the variables have been met
</Description>
          </Tag>
          <Tag Name="Step_000" TagType="Base" DataType="SFC_STEP" Radix="NullType" ExternalAccess="Read/Write">
            <Description>
Step 2 needs a confirmation from the HMI. Latching BIT_Logic[0].7 will have the confirmation popup appear as soon as it enters the step needing a confirmation but it won't go to the next step until it's confirmed and all the variables have been met
</Description>
          </Tag>
          <Tag Name="PIDE_01" TagType="Base" DataType="PID_ENHANCED" Radix="NullType" ExternalAccess="Read/Write">
            <Description>
Step 2 needs a confirmation from the HMI. Latching BIT_Logic[0].7 will have the confirmation popup appear as soon as it enters the step needing a confirmation but it won't go to the next step until it's confirmed and all the variables have been met
</Description>
          </Tag>
        </Tags>
        <Routines>
          <Routine Name="_05_Analog_Inputs" Type="RLL">
            <RLLContent>
              <Rung Number="0" Type="N">
                <Comment>Stop Step Logic</Comment>
                <Text>Analog_Input(LIT_2017,AI_ECP100_C_2.Ch00.Data,Cooker1.BIT_Logic[1].0,Cooker1.BIT_Logic[1].2);</Text>
              </Rung>
              <Rung Number="1" Type="N">
                <Text>Analog_Input(TIT_2015,AI_ECP100_C_3.Ch02.Data,Cooker1.BIT_Logic[1].0,Cooker1.BIT_Logic[1].2);</Text>
              </Rung>
            </RLLContent>
          </Routine>
          <Routine Name="_02_Enable_Logic" Type="RLL">
            <RLLContent>
              <Rung Number="0" Type="N">
                <Comment>Stop Step Logic</Comment>
                <Text>XIO(Cooker1.BIT_HMI[0].10)OTE(Cooker1.BIT_Logic[0].1);</Text>
              </Rung>
              <Rung Number="1" Type="N">
                <Text>XIC(Cooker1.BIT_HMI[0].11)OTE(Cooker1.BIT_Logic[0].11);</Text>
              </Rung>
              <Rung Number="2" Type="N">
                <Text>[EQU(Cooker1.Index,0) XIC(Cooker1_Recipe.Step[0].Heat_Enabled) ,EQU(Cooker1.Index,1) XIC(Cooker1_Recipe.Step[1].Heat_Enabled) ,EQU(Cooker1.Index,2) XIC(Cooker1_Recipe.Step[2].Heat_Enabled) ,EQU(Cooker1.Index,3) XIC(Cooker1_Recipe.Step[3].Heat_Enabled) ,EQU(Cooker1.Index,4) XIC(Cooker1_Recipe.Step[4].Heat_Enabled) ]OTE(Cooker1_HeatHold_Enabled01);</Text>
              </Rung>
              <Rung Number="3" Type="N">
                <Text>[EQU(Cooker1.Index,5) XIC(Cooker1_Recipe.Step[5].Heat_Enabled) ,EQU(Cooker1.Index,6) XIC(Cooker1_Recipe.Step[6].Heat_Enabled) ,EQU(Cooker1.Index,7) XIC(Cooker1_Recipe.Step[7].Heat_Enabled) ,EQU(Cooker1.Index,8) XIC(Cooker1_Recipe.Step[8].Heat_Enabled) ,EQU(Cooker1.Index,9) XIC(Cooker1_Recipe.Step[9].Heat_Enabled) ]OTE(Cooker1_HeatHold_Enabled02);</Text>
              </Rung>
              <Rung Number="4" Type="N">
                <Text>[EQU(Cooker1.Index,10) XIC(Cooker1_Recipe.Step[10].Heat_Enabled) ,EQU(Cooker1.Index,11) XIC(Cooker1_Recipe.Step[11].Heat_Enabled) ,EQU(Cooker1.Index,12) XIC(Cooker1_Recipe.Step[12].Heat_Enabled) ,EQU(Cooker1.Index,13) XIC(Cooker1_Recipe.Step[13].Heat_Enabled) ,EQU(Cooker1.Index,14) XIC(Cooker1_Recipe.Step[14].Heat_Enabled) ]OTE(Cooker1_HeatHold_Enabled03);</Text>
              </Rung>
              <Rung Number="5" Type="N">
                <Text>[EQU(Cooker1.Index,15) XIC(Cooker1_Recipe.Step[15].Heat_Enabled) ,EQU(Cooker1.Index,16) XIC(Cooker1_Recipe.Step[16].Heat_Enabled) ,EQU(Cooker1.Index,17) XIC(Cooker1_Recipe.Step[17].Heat_Enabled) ,EQU(Cooker1.Index,18) XIC(Cooker1_Recipe.Step[18].Heat_Enabled) ,EQU(Cooker1.Index,19) XIC(Cooker1_Recipe.Step[19].Heat_Enabled) ]OTE(Cooker1_HeatHold_Enabled04);</Text>
              </Rung>
              <Rung Number="6" Type="N">
                <Text>[XIC(Cooker1_HeatHold_Enabled01) ,XIC(Cooker1_HeatHold_Enabled02) ,XIC(Cooker1_HeatHold_Enabled03) ,XIC(Cooker1_HeatHold_Enabled04) ]OTE(Cooker1_HeatHold_Enabled);</Text>
              </Rung>
              <Rung Number="7" Type="N">
                <Text>[EQU(Cooker1.Index,0) XIC(Cooker1_Recipe.Step[0].Cool_Enabled) ,EQU(Cooker1.Index,1) XIC(Cooker1_Recipe.Step[1].Cool_Enabled) ,EQU(Cooker1.Index,2) XIC(Cooker1_Recipe.Step[2].Cool_Enabled) ,EQU(Cooker1.Index,3) XIC(Cooker1_Recipe.Step[3].Cool_Enabled) ,EQU(Cooker1.Index,4) XIC(Cooker1_Recipe.Step[4].Cool_Enabled) ]OTE(Cooker1_CoolHold_Enabled01);</Text>
              </Rung>
              <Rung Number="8" Type="N">
                <Text>[EQU(Cooker1.Index,5) XIC(Cooker1_Recipe.Step[5].Cool_Enabled) ,EQU(Cooker1.Index,6) XIC(Cooker1_Recipe.Step[6].Cool_Enabled) ,EQU(Cooker1.Index,7) XIC(Cooker1_Recipe.Step[7].Cool_Enabled) ,EQU(Cooker1.Index,8) XIC(Cooker1_Recipe.Step[8].Cool_Enabled) ,EQU(Cooker1.Index,9) XIC(Cooker1_Recipe.Step[9].Cool_Enabled) ]OTE(Cooker1_CoolHold_Enabled02);</Text>
              </Rung>
              <Rung Number="9" Type="N">
                <Text>[EQU(Cooker1.Index,10) XIC(Cooker1_Recipe.Step[10].Cool_Enabled) ,EQU(Cooker1.Index,11) XIC(Cooker1_Recipe.Step[11].Cool_Enabled) ,EQU(Cooker1.Index,12) XIC(Cooker1_Recipe.Step[12].Cool_Enabled) ,EQU(Cooker1.Index,13) XIC(Cooker1_Recipe.Step[13].Cool_Enabled) ,EQU(Cooker1.Index,14) XIC(Cooker1_Recipe.Step[14].Cool_Enabled) ]OTE(Cooker1_CoolHold_Enabled03);</Text>
              </Rung>
              <Rung Number="10" Type="N">
                <Text>[EQU(Cooker1.Index,15) XIC(Cooker1_Recipe.Step[15].Cool_Enabled) ,EQU(Cooker1.Index,16) XIC(Cooker1_Recipe.Step[16].Cool_Enabled) ,EQU(Cooker1.Index,17) XIC(Cooker1_Recipe.Step[17].Cool_Enabled) ,EQU(Cooker1.Index,18) XIC(Cooker1_Recipe.Step[18].Cool_Enabled) ,EQU(Cooker1.Index,19) XIC(Cooker1_Recipe.Step[19].Cool_Enabled) ]OTE(Cooker1_CoolHold_Enabled04);</Text>
              </Rung>
              <Rung Number="11" Type="N">
                <Text>[XIC(Cooker1_CoolHold_Enabled01) ,XIC(Cooker1_CoolHold_Enabled02) ,XIC(Cooker1_CoolHold_Enabled03) ,XIC(Cooker1_CoolHold_Enabled04) ]OTE(Cooker1_CoolHold_Enabled);</Text>
              </Rung>
            </RLLContent>
          </Routine>
          <Routine Name="C_09_Cooker_Device_PIDE" Type="FBD"/>
        </Routines>
      </Program>
    </Programs>
  </Controller>
</RSLogix5000Content>
`;

// src/cli.ts
var VERSION = "1.1.0";
function printHelp() {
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
function getFlagValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return;
}
function resolveXmlInput(targetArg, useSample) {
  if (useSample || targetArg === "--sample") {
    return { xml: SAMPLE_BREWERY_L5X, label: "brewery-sample.L5X" };
  }
  if (!targetArg || targetArg.startsWith("--")) {
    throw new Error("Missing .L5X file path (or pass --sample / useSample=true to run against the built-in sample).");
  }
  if (/\.acd$/i.test(targetArg)) {
    throw new Error(`"${targetArg}" is a binary .ACD archive. l5x-inspector parses plain-text .L5X XML exports in Node.js. Unpack .ACD 100% locally in WebAssembly (0 bytes uploaded) at https://runglens.dtclens.com/acd-to-l5x`);
  }
  const abs = resolve(process.cwd(), targetArg);
  return { xml: readFileSync(abs, "utf8"), label: targetArg };
}
function loadXmlInput(targetArg, useSample) {
  try {
    return resolveXmlInput(targetArg, useSample);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}
function buildAuditPayload(xml, label) {
  const t0 = performance.now();
  const proj = parseL5xProject(xml);
  const elapsedMs = Math.round((performance.now() - t0) * 10) / 10;
  const hazards = proj.xrefSummaries.filter((s) => s.multipleOteHazard);
  const encryptedCount = [...proj.programs, ...proj.aois].flatMap((p) => p.routines).filter((r) => r.isEncrypted).length;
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
        oteLocations: proj.lookupXref(h.baseTag).filter((o) => o.opcode === "OTE" && o.access === "write").map((o) => `${o.programKind}:${o.programName}/${o.routineName}#Rung${o.rungNumber} (${o.rawOperand})`)
      }))
    }
  };
}
function buildXrefPayload(xml, tagQuery, writesOnly) {
  const proj = parseL5xProject(xml);
  const qLower = tagQuery.toLowerCase();
  const matches = proj.xrefSummaries.filter((s) => s.baseTag.toLowerCase() === qLower || s.baseTag.toLowerCase().includes(qLower));
  return {
    proj,
    matches,
    json: matches.map((m) => ({
      ...m,
      hits: proj.lookupXref(m.baseTag).filter((h) => !writesOnly || h.access === "write")
    }))
  };
}
function buildRungSvgResult(xml, progName, routName, rungNum) {
  const proj = parseL5xProject(xml);
  const container = proj.programs.find((p) => p.name.toLowerCase() === progName.toLowerCase()) || proj.aois.find((a) => a.name.toLowerCase() === progName.toLowerCase());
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
    tagDescriptions: lookup
  });
}
function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.length === 0 || rawArgs.includes("-h") || rawArgs.includes("--help")) {
    printHelp();
    return;
  }
  const cmd = rawArgs[0];
  const rest = rawArgs.slice(1);
  const useSample = rest.includes("--sample");
  const jsonOut = rest.includes("--json");
  const positional = rest.filter((a, i) => {
    if (a.startsWith("--"))
      return false;
    const prev = i > 0 ? rest[i - 1] : "";
    if (prev === "--program" || prev === "--routine" || prev === "--rung" || prev === "--out")
      return false;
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
      console.log(`Inventory  : ${proj.stats.programCount} programs, ${proj.stats.aoiCount} AOIs, ${proj.stats.routineCount} routines, ` + `${proj.stats.totalRungCount} RLL rungs, ${proj.stats.controllerTagCount + proj.stats.programTagCount} tags, ` + `${proj.stats.udtCount} UDTs, ${proj.stats.moduleCount} I/O modules`);
      if (encryptedCount > 0 || proj.stats.nonRllRoutineCount > 0) {
        console.log(`Boundaries : ${proj.stats.nonRllRoutineCount} non-RLL routine(s) (ST/FBD/SFC), ${encryptedCount} source-protected routine(s)`);
      }
      console.log(`Hazards    : ${hazards.length} program-scoped [MULTI-OTE] duplicate coil hazard(s)`);
      for (const h of hazards) {
        const locs = proj.lookupXref(h.baseTag).filter((o) => o.opcode === "OTE" && o.access === "write").map((o) => `${o.programName}/${o.routineName}#R${o.rungNumber}`).join(", ");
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
      console.log(`
Tag: ${m.baseTag} [${m.scope}] (${m.dataType || "unknown"})${hazardBadge} — ${m.writeCount} write(s), ${m.readCount} read(s)`);
      if (m.description)
        console.log(`  Description: ${m.description}`);
      for (const occ of proj.lookupXref(m.baseTag)) {
        if (writesOnly && occ.access !== "write")
          continue;
        const badge = occ.access === "write" ? "WRITE" : "READ ";
        console.log(`  [${badge}] ${occ.opcode.padEnd(5)} ${occ.rawOperand.padEnd(32)} @ ${occ.programName}/${occ.routineName} Rung #${occ.rungNumber}`);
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
    let svg;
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
      process.stdout.write(svg + `
`);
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
var MCP_TOOLS = [
  {
    name: "audit_l5x_controller",
    description: "Inspect a local plain-text .L5X PLC XML export: controller metadata, programs/AOIs/UDTs/I/O module counts, and program-scoped [MULTI-OTE] duplicate-coil hazards.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "Local path to .L5X export file" },
        useSample: { type: "boolean", description: "Set true to inspect the built-in brewery sample controller" }
      }
    }
  },
  {
    name: "trace_l5x_tag_xref",
    description: "Trace every destructive write (OTE, OTL, OTU, MOV, CPT, COP, FAL, TON, CTU) and read condition for a PLC tag across programs and AOIs.",
    inputSchema: {
      type: "object",
      properties: {
        tagQuery: { type: "string", description: "Controller or program tag name (exact or substring)" },
        filePath: { type: "string", description: "Local path to .L5X export file" },
        useSample: { type: "boolean", description: "Set true to query the built-in brewery sample controller" },
        writesOnly: { type: "boolean", description: "Return only destructive write instructions" }
      },
      required: ["tagQuery"]
    }
  },
  {
    name: "render_l5x_rung_svg",
    description: "Render a single Relay Ladder Logic (RLL) rung from a .L5X PLC export into a standalone ANSI / NFPA-79 vector <svg> schematic.",
    inputSchema: {
      type: "object",
      properties: {
        programName: { type: "string", description: "Program or AOI name (e.g. MashCooler_AutoLogic)" },
        routineName: { type: "string", description: "Routine name (e.g. _04_HMI)" },
        rungNumber: { type: "number", description: "Zero-based rung number (e.g. 0)" },
        filePath: { type: "string", description: "Local path to .L5X export file" },
        useSample: { type: "boolean", description: "Set true to render from the built-in brewery sample" }
      },
      required: ["programName", "routineName", "rungNumber"]
    }
  }
];
function writeMcpMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}
`);
}
function startMcpStdioServer() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (rawLine) => {
    const trimmed = rawLine.trim();
    if (!trimmed)
      return;
    let rpc;
    try {
      rpc = JSON.parse(trimmed);
    } catch {
      writeMcpMessage({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const hasId = Object.prototype.hasOwnProperty.call(rpc, "id") && rpc.id !== undefined;
    const id = rpc.id ?? null;
    const method = String(rpc.method || "");
    if (method === "notifications/initialized" || method === "notifications/cancelled")
      return;
    if (method === "ping") {
      if (hasId)
        writeMcpMessage({ jsonrpc: "2.0", id, result: {} });
      return;
    }
    if (method === "initialize") {
      writeMcpMessage({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: String(rpc.params?.protocolVersion || "2025-03-26"),
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "l5x-inspector", version: VERSION }
        }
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
      const args = rpc.params?.arguments || {};
      try {
        const useSample = Boolean(args.useSample) || !args.filePath;
        const { xml, label } = resolveXmlInput(typeof args.filePath === "string" ? args.filePath : undefined, useSample);
        if (toolName === "audit_l5x_controller") {
          const { json } = buildAuditPayload(xml, label);
          writeMcpMessage({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(json, null, 2) }] }
          });
          return;
        }
        if (toolName === "trace_l5x_tag_xref") {
          const tagQuery = String(args.tagQuery || "").trim();
          if (!tagQuery)
            throw new Error("tagQuery is required.");
          const { json } = buildXrefPayload(xml, tagQuery, Boolean(args.writesOnly));
          writeMcpMessage({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(json, null, 2) }] }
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
            result: { content: [{ type: "text", text: svg }] }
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
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }]
          }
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
