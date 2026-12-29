/**
 * Forecast discussion text: splits the product into sections, and undoes the line
 * breaks NWS adds about every 70 characters, keeping the ones that carry meaning.
 * No page access, so it can be tested in Node.
 */
(function (global) {
  "use strict";

  /* NWS offices wrap at 65 to 80 characters. A line this long, counting the next
     line's first word, was probably broken to fit. A line that stops in the middle
     of a sentence needs less evidence. */
  const WRAP_WIDTH = 60;
  const WRAP_WIDTH_IN_SENTENCE = 50;

  /* Indent, marker, spaces. Some offices leave out the space, as in "-Showers". */
  const BULLET = /^(\s*)(?:([-*•])(?:\s+(?=\S)|(?=[A-Z][a-z]))|(\+|o(?=\s+[A-Z0-9])|\d{1,2}[.)])\s+(?=\S))/;
  /* Also lists of zones, such as "MIZ047-049-" */
  const SPLIT_WORD = /[^\s-]-$/;
  const ABBREVIATION = /\b(?:St|Mt|Ft|U\.S)\.$/;
  /* The end of an entry in the warnings list, such as "for MIZ047>049-053." */
  const ENDS_ZONES = /(?:^|[A-Z]{3}|[->])\d{3}\.$/;
  const ENDS_SENTENCE = /[.!?:;]["')\]]*$/;
  /* Spaces that line up columns, unlike the two that can follow a sentence */
  const COLUMN_GAP = /[^\s.!?:;,"')\]] {2,}\S|\S {3,}\S|\S\t+\S/;
  /* Rules and grids, such as "-----" or "| 10 | 20 |" */
  const DRAWN = /^[-=_*~+|:.\s]{4,}$|\|.*\|/;
  /* Lines that start something new even after a long line: "MI...Wind Advisory",
     "AVIATION...Smith" and the office's name at the top of the product */
  const LABEL = /^\s*[A-Z][A-Z\/ -]+\.\.\.(?=[A-Z]|$)|^National Weather Service .{3,30}$/;

  /** A row with aligned columns, or one that is mostly numbers. */
  function isTableRow(line) {
    const text = line.replace(BULLET, "").trim();
    if (COLUMN_GAP.test(text) || DRAWN.test(text)) return true;
    const words = text.split(/\s+/);
    const values = words.filter(function (word) {
      return /^[-+.]?\d|^(?:\/|M|T|MM|--+)$/.test(word);
    });
    return words.length > 2 && values.length / words.length >= 0.6;
  }

  /** A few words with no end to the sentence, such as the forecaster's name. */
  function isSignature(text) {
    return text.length < 25 && !ENDS_SENTENCE.test(text);
  }

  /** Whether the break between two lines is only there to fit the page. */
  function isWrapped(line, next) {
    const text = line.trim();
    const following = next.trim();
    const width = text.length + 1 + following.split(/\s/)[0].length;
    if (LABEL.test(next)) return false;
    if (SPLIT_WORD.test(text) || ABBREVIATION.test(text)) return true;
    if (ENDS_ZONES.test(text)) return false;
    /* Entries in the warnings list can also be indented */
    if (ENDS_SENTENCE.test(text)) {
      return width >= WRAP_WIDTH && !/^\s{3,}/.test(next) && !isSignature(following);
    }
    return /^[a-z]/.test(following) || width >= WRAP_WIDTH_IN_SENTENCE;
  }

  function hasWrappedLine(lines) {
    return lines.some(function (line, i) {
      return i > 0 && isWrapped(lines[i - 1], line);
    });
  }

  /** Tables and aligned lists. When in doubt, yes: a scrambled table is worse. */
  function isPreformatted(lines) {
    const rows = lines.map(isTableRow);
    const adjacent = rows.some(function (isRow, i) {
      return i > 0 && isRow && rows[i - 1];
    });
    return adjacent || (rows.indexOf(true) >= 0 && !hasWrappedLine(lines));
  }

  /**
   * Whether a line that looks like a bullet is one. A number, "+" or "o" can also
   * be part of a sentence that happened to wrap there.
   */
  function startsBullet(marker, line, previous, current) {
    if (!previous) return true;
    /* A range that wrapped, such as "25" then "- 35 mph" */
    const isRange = /\d$/.test(previous) && /^\s*-\s+\d/.test(line);
    if (/[-*•]/.test(marker)) return current.type === "bullet" || !isRange;
    if (current.type === "bullet" && parseInt(marker, 10) === parseInt(current.marker, 10) + 1) {
      return true;
    }
    return ENDS_SENTENCE.test(previous) || !isWrapped(previous, line);
  }

  /** Join two lines of a sentence, without a space after a split hyphenated word. */
  function join(text, next) {
    const splitWord = SPLIT_WORD.test(text) && !/^(?:to|and|or)\s/.test(next);
    return text + (splitWord ? "" : " ") + next;
  }

  /** Lines of one paragraph or bullet as text, with "\n" for each break that is kept. */
  function unwrap(lines) {
    let out = lines[0].trim();
    for (let i = 1; i < lines.length; i++) {
      const next = lines[i].trim();
      out = isWrapped(lines[i - 1], lines[i]) ? join(out, next) : out + "\n" + next;
    }
    return out;
  }

  /** Blocks for a run of lines with no blank line among them. */
  function parseGroup(lines) {
    if (isPreformatted(lines)) return [{ type: "preformatted", text: lines.join("\n") }];

    const blocks = [];
    let current = null;
    lines.forEach(function (line, i) {
      const bullet = line.match(BULLET);
      const marker = bullet && (bullet[2] || bullet[3]);
      if (marker && startsBullet(marker, line, lines[i - 1], current)) {
        current = {
          type: "bullet",
          marker: marker,
          level: Math.min(3, Math.floor(bullet[1].length / 2)),
          lines: [line.slice(bullet[0].length)],
        };
        blocks.push(current);
      } else if (current) {
        /* Offices differ in whether they indent these, so it means nothing here */
        current.lines.push(current.type === "bullet" ? line.trim() : line);
      } else {
        current = { type: "paragraph", lines: [line] };
        blocks.push(current);
      }
    });
    return blocks.map(function (block) {
      const text = unwrap(block.lines);
      if (block.type === "paragraph") return { type: "paragraph", text: text };
      return { type: "bullet", marker: block.marker, level: block.level, text: text };
    });
  }

  /**
   * @param {string} text - discussion text as sent by NWS
   * @returns {object[]} in order: {type: "paragraph", text}, {type: "bullet",
   *   marker, level, text} and {type: "preformatted", text}. A "\n" in a
   *   paragraph or bullet is a break to keep.
   */
  function parse(text) {
    const blocks = [];
    let group = [];

    /* A table's parts can be separated by blank lines: keep them aligned */
    function addBlock(block) {
      const last = blocks[blocks.length - 1];
      if (last && last.type === "preformatted" && block.type === "preformatted") {
        last.text += "\n\n" + block.text;
      } else {
        blocks.push(block);
      }
    }

    String(text || "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .concat("")
      .forEach(function (line) {
        line = line.trimEnd();
        if (line) {
          group.push(line);
        } else if (group.length) {
          parseGroup(group).forEach(addBlock);
          group = [];
        }
      });
    return blocks;
  }

  function afdNormName(n) {
    return String(n)
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, " ")
      .trim();
  }

  function afdIsOmittedSectionName(n) {
    const k = afdNormName(n);
    return (
      k === "AVIATION" ||
      k.indexOf("AVIATION") === 0 ||
      k === "MARINE" ||
      k.indexOf("MARINE") === 0 ||
      k === "WATERCRAFT" ||
      k.indexOf("WATERCRAFT") === 0 ||
      k === "COASTAL WATERS" ||
      k.indexOf("COASTAL WATERS") === 0
    );
  }

  /* Topics that end an omitted part inside a section. Other headings there, such as
     "DTW THRESHOLD PROBABILITIES...", are details of the omitted part. */
  const OTHER_TOPIC =
    /^(?:KEY MESSAGES?|UPDATE|SYNOPSIS|DISCUSSION|NEAR TERM|SHORT TERM|LONG TERM|EXTENDED|CLIMATE|HYDROLOGY|FIRE WEATHER|BEACHES|TIDES|COASTAL FLOODING)\b(?!.*\b(?:AVIATION|MARINE)\b)/;

  /** Name in a sub-header line inside a section, such as "MARINE...", or "". */
  function embeddedHeaderName(line) {
    const m = line.trim().match(/^\.?([A-Z][A-Z0-9 /-]{1,42})\.{2,3}$/);
    return m ? m[1] : "";
  }

  function cleanAfdSectionBody(bodyLines) {
    let omitting = false;
    let lines = bodyLines.filter(function (line) {
      const name = embeddedHeaderName(line);
      if (name && afdIsOmittedSectionName(name)) omitting = true;
      else if (OTHER_TOPIC.test(name)) omitting = false;
      return !omitting;
    });

    for (let j = 0; j < lines.length; j++) {
      if (String(lines[j]).trim() === "$$") {
        lines = lines.slice(0, j);
        break;
      }
    }

    while (lines.length) {
      const last = String(lines[lines.length - 1]).trim();
      if (last === "" || last === "&&" || last === "$$") {
        lines.pop();
        continue;
      }
      break;
    }

    /* Keep the first line's indent, which can line up a table's header */
    return lines.join("\n").replace(/^(?:\s*\n)+/, "").trimEnd();
  }

  /** False for a body with only its issue time, left when the rest was omitted. */
  function hasContent(body) {
    return body.split("\n").some(function (line) {
      return line.trim() && !/^\s*(?:issued|updated)\s.*\d{4}\s*$/i.test(line);
    });
  }

  /**
   * The product's sections, without the aviation and marine ones.
   * @returns {object[]} {title, headerLine, body}, or none if it can't be split
   */
  function parseSections(productText) {
    const raw = String(productText || "");
    if (!raw.trim()) return [];

    const lines = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

    const sectionStarts = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const m = line.match(/^\.(?<name>[A-Z0-9][A-Z0-9 \/-]{2,40}?)(?:\.\.\.|\.{2}|\.)/);
      if (!m) continue;
      let nm = (m.groups && m.groups.name) || m[1] || "";
      nm = String(nm).trim();
      if (!nm) continue;
      sectionStarts.push({ idx: i, name: nm });
    }

    if (!sectionStarts.length) return [];

    const out = [];
    for (let si = 0; si < sectionStarts.length; si++) {
      const s = sectionStarts[si];
      const startLine = s.idx;
      const endLine = si + 1 < sectionStarts.length ? sectionStarts[si + 1].idx : lines.length;
      const headerLine = lines[startLine] || "";
      const bodyLines = lines.slice(startLine + 1, endLine);

      const title = s.name;
      if (afdIsOmittedSectionName(title)) continue;

      const body = cleanAfdSectionBody(bodyLines);
      if (!hasContent(body)) continue;

      out.push({
        title: title,
        headerLine: headerLine.trim(),
        body: body,
      });
    }

    return out;
  }

  global.BetterWeatherDiscussion = { parse: parse, parseSections: parseSections };
})(typeof window !== "undefined" ? window : this);
