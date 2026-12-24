"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const window = {};
const source = fs.readFileSync(path.join(__dirname, "..", "js", "discussionText.js"), "utf8");
vm.runInNewContext(source, { window });

/** Copied out of the vm, whose arrays fail strict comparison. */
const parse = (text) => JSON.parse(JSON.stringify(window.BetterWeatherDiscussion.parse(text)));
const paragraph = (text) => ({ type: "paragraph", text });
const bullet = (text, marker = "-", level = 0) => ({ type: "bullet", marker, level, text });
const preformatted = (text) => ({ type: "preformatted", text });

test("wrapped lines join into paragraphs, separated by blank lines", () => {
  const text = [
    "An amplified North American trough axis is exiting east of the ",
    "Rockies early this morning, with consolidation of upper-level PV at",
    "the base of the trough.",
    "",
    "   ",
    "Another round of showers arrives before and with the frontal passage",
    "centered around or shortly after midnight.",
  ];
  const expected = [
    paragraph(
      "An amplified North American trough axis is exiting east of the Rockies early this " +
        "morning, with consolidation of upper-level PV at the base of the trough."
    ),
    paragraph(
      "Another round of showers arrives before and with the frontal passage centered around " +
        "or shortly after midnight."
    ),
  ];
  for (const newline of ["\n", "\r\n", "\r"]) assert.deepEqual(parse(text.join(newline)), expected);
});

test("a short line in the middle of a sentence still joins", () => {
  assert.deepEqual(parse("Small Craft Advisory from 7 PM this evening until 7 PM\nEST Saturday."), [
    paragraph("Small Craft Advisory from 7 PM this evening until 7 PM EST Saturday."),
  ]);
  assert.deepEqual(parse("Expect rain\nand snow."), [paragraph("Expect rain and snow.")]);
});

test("bullets are separate items, with or without indented continuations", () => {
  const text = `- A round of showers is expected tonight along a cold front with a
  low chance for isolated strong storms.
- A Wind Advisory is in effect tonight through 7 PM Thursday for
strong wind gusts up to 45 mph (locally higher possible), with gusts
of 40 to 45 mph remaining possible on Friday.
  * Nested`;
  assert.deepEqual(parse(text), [
    bullet(
      "A round of showers is expected tonight along a cold front with a low chance for " +
        "isolated strong storms."
    ),
    bullet(
      "A Wind Advisory is in effect tonight through 7 PM Thursday for strong wind gusts up to " +
        "45 mph (locally higher possible), with gusts of 40 to 45 mph remaining possible on Friday."
    ),
    bullet("Nested", "*", 1),
  ]);
  assert.deepEqual(parse(" -  A low chance of flurries (Christmas Eve\n    day)."), [
    bullet("A low chance of flurries (Christmas Eve day)."),
  ]);
  assert.deepEqual(parse("-Showers will arrive\n-Cold tonight"), [
    bullet("Showers will arrive"),
    bullet("Cold tonight"),
  ]);
});

test("numbered items are bullets, but a number that wrapped to a new line is not", () => {
  const items = "1) Heavy rain and gusty winds are possible Wednesday into Thursday\n2) Colder";
  assert.deepEqual(parse(items), [
    bullet("Heavy rain and gusty winds are possible Wednesday into Thursday", "1)"),
    bullet("Colder", "2)"),
  ]);
  const sentence = "Westerly winds behind the front will gust to 40 mph along Interstate\n94. Then calm.";
  assert.deepEqual(parse(sentence), [paragraph(sentence.replace("\n", " "))]);
});

test("a range or abbreviation that wrapped stays in its sentence", () => {
  for (const text of [
    "Winds increase through the afternoon and reach 25\n- 35 mph by sunset across the area.",
    "The band of snow sets up tonight near St.\nLouis and points east.",
  ]) {
    assert.deepEqual(parse(text), [paragraph(text.replace("\n", " "))]);
  }
});

test("a line ending in a hyphenated word joins without a space", () => {
  const cases = [
    ["as moisture continues to stream in from the south with gusty south-\nsoutheasterly winds today.",
      "gusty south-southeasterly winds"],
    ["the rain rate will reach between one and two inches with gusts of 40-\n50 mph.", "of 40-50 mph"],
    // Not one word: the hyphen stands for the word that follows later
    ["thickening clouds will spread from west to east through the mid-\nto upper-levels.",
      "the mid- to upper-levels"],
    ["showers will continue to spread into the area through this evening -\nthen end.",
      "evening - then end"],
  ];
  for (const [text, joined] of cases) {
    const [block, ...rest] = parse(text);
    assert.ok(block.text.includes(joined), block.text);
    assert.equal(rest.length, 0);
  }
});

test("label lines and lists of values keep their breaks", () => {
  for (const text of [
    "(Today through Thursday)\nIssued at 140 AM MST Wed Dec 23 2026",
    "BOS: 69F (2015)\nORH: 65F (2015)\nPVD: 69F (2015)",
    "WI...None.\nLM...None.",
    "Highs will be in the 30s to low 40s, including Christmas Day.\nArcher",
    "DISCUSSION...Frank/Loconto/Dooley/Mensch/Belk/Nocera\nAVIATION...Dooley/Mensch",
  ]) {
    assert.deepEqual(parse(text), [paragraph(text)]);
  }
});

test("each entry in the warnings list starts a line, and its zones join it", () => {
  const text = `MI...Wind Advisory from 10 PM this evening to 10 PM EST Thursday for
     MIZ047>049-053-
     055.
     Gale Warning from 9 PM this evening to 4 AM EST Saturday for LHZ362.
OH...None.`;
  assert.deepEqual(parse(text), [
    paragraph(
      "MI...Wind Advisory from 10 PM this evening to 10 PM EST Thursday for MIZ047>049-053-055.\n" +
        "Gale Warning from 9 PM this evening to 4 AM EST Saturday for LHZ362.\nOH...None."
    ),
  ]);
});

test("warnings that aren't indented are separate too", () => {
  const text = `Wind Advisory until 9 PM CST this evening for KSZ058-KSZ059.
Winter Storm Warning until noon CST Thursday for KSZ010-KSZ011.`;
  assert.deepEqual(parse(text), [paragraph(text)]);
});

test("tables and aligned columns are kept exactly, including blank lines inside", () => {
  for (const text of [
    "Detroit: 59 Degrees (Set in 2015)\nFlint:   62 Degrees (Set in 2015)\nSaginaw: 62 Degrees (Set in 2015)",
    "    Tdy Thu     Fri\n-------------------\nBIL 026 015/035 028/039\n    0/U 00/U    00/B",
    "Station          Dec 23\n\nSanta Rosa       19 / 1990\nNapa             17 / 1990",
    "Dallas   28  49  30  62 /   0   0   0   0",
  ]) {
    assert.deepEqual(parse(text), [preformatted(text)]);
  }
});

test("stray double spaces don't turn prose into a table", () => {
  const text =
    "High pressure will  build over the region tonight.  Light winds and\nclear skies are expected.";
  assert.equal(parse(text)[0].type, "paragraph");
});

test("markup is left as it was written", () => {
  assert.deepEqual(parse("Temps <b>&lt; 32F</b> & falling."), [
    paragraph("Temps <b>&lt; 32F</b> & falling."),
  ]);
});

test("empty input has no blocks", () => {
  for (const empty of ["", " \r\n\t\n", null, undefined]) assert.deepEqual(parse(empty), []);
});

test("a section left with only its issue time is not shown", () => {
  const titles = (text) =>
    Array.from(window.BetterWeatherDiscussion.parseSections(text), (section) => section.title);
  const issued = ".PREV DISCUSSION...\nIssued at 102 PM EST Wed Dec 23 2026\n\n";
  const rest = "AVIATION...\n\nLow clouds across the region.\n\n&&\n\n.CLIMATE...\nRecord highs.\n";
  assert.deepEqual(titles(issued + rest), ["CLIMATE"]);
  assert.deepEqual(titles(issued + "Showers tonight.\n\n" + rest), ["PREV DISCUSSION", "CLIMATE"]);
});

test("only the aviation and marine parts of a section are left out", () => {
  const text = `.PREV DISCUSSION...
Issued at 240 AM EST Wed Dec 23 2026

AVIATION...
Low clouds.

DTW THRESHOLD PROBABILITIES...
* High confidence in rain.

DISCUSSION...
Showers tonight.

MARINE...
Gales.

CLIMATE...
Record highs.

$$
Forecaster`;
  const [section] = window.BetterWeatherDiscussion.parseSections(text);
  assert.equal(
    section.body,
    "Issued at 240 AM EST Wed Dec 23 2026\n\nDISCUSSION...\nShowers tonight.\n\nCLIMATE...\nRecord highs."
  );
});

/* Complete products issued on 2026-12-23 by Anchorage, Billings, Detroit,
   Huntsville and San Francisco */
const samples = path.join(__dirname, "fixtures", "discussions");
const read = (office) => fs.readFileSync(path.join(samples, office + ".txt"), "utf8");
const withoutSpaces = (text) => text.replace(/\s+/g, "");

for (const file of fs.readdirSync(samples)) {
  const office = path.basename(file, ".txt");

  test(`${office}: no text is lost, added or reordered`, () => {
    const blocks = parse(read(office));
    const all = blocks.map((block) => (block.marker || "") + block.text).join("");
    assert.equal(withoutSpaces(all), withoutSpaces(read(office)));
  });

  test(`${office}: long prose lines never break in the middle of a sentence`, () => {
    for (const block of parse(read(office))) {
      if (block.type === "preformatted") continue;
      const lines = block.text.split("\n");
      for (const line of lines.slice(0, -1)) {
        assert.ok(line.length < 60 || /[.!?:;][)"']*$/.test(line), line);
      }
    }
  });
}

test("sample text reads as intended", () => {
  const detroit = parse(read("DTX"));
  assert.ok(detroit.some((b) => b.text.includes("gusty south-southeasterly winds today.")));
  assert.equal(detroit.filter((b) => b.type === "bullet").length, 6);
  assert.ok(parse(read("HUN")).filter((b) => b.type === "bullet").length >= 3);

  const tables = (office) => parse(read(office)).filter((b) => b.type === "preformatted");
  assert.deepEqual(tables("DTX").map((b) => b.text.split("\n").length), [3]);
  assert.match(tables("BYZ")[0].text, /^ {4}Tdy Thu .*\n-+\nBIL 026 /);
  assert.match(tables("MTR")[0].text, /^Station .*\n\nSanta Rosa  .*\nNapa  /);
  assert.equal(tables("AFC").length, 0);
});
