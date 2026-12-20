import { expect, test } from "bun:test";
import { sessionCardQuestion } from "./sessionCardPrompt";

const TRUST = [
  "$ claude",
  "",
  "────────────────────────────────────────────────────────",
  " Trust this folder?",
  "",
  " /tmp/project",
  "",
  " ❯ No, exit",
  "   Yes, I trust this folder",
  "",
  " enter to confirm · esc to cancel",
];

const NUMBERED = [
  "● I can do that.",
  "────────────────────────────────────────────────────────",
  " Which time slot do we propose?",
  "",
  " ❯ 1. 10:00 AM",
  "   2. 2:00 PM",
  "   3. Type something.",
  "",
  " Enter to select · Esc to cancel",
];

test("a screen with no menu asks nothing", () => {
  expect(sessionCardQuestion(undefined)).toBeNull();
  expect(sessionCardQuestion([])).toBeNull();
  expect(sessionCardQuestion(["$ ls", "notes.md"])).toBeNull();
});

test("a cursor menu gives its question and choices", () => {
  const question = sessionCardQuestion(TRUST);
  expect(question?.options.map((option) => option.label)).toEqual([
    "No, exit",
    "Yes, I trust this folder",
  ]);
  expect(question?.lines.join("\n")).toContain("Trust this folder?");
  expect(question?.lines.join("\n")).not.toContain("Yes, I trust");
  expect(question?.several).toBe(false);
  expect(question?.options.every((option) => option.input)).toBe(true);
});

test("a numbered menu answers by number and leaves typing to the terminal", () => {
  const question = sessionCardQuestion(NUMBERED);
  expect(
    question?.options.map((option) => [option.key, option.label, option.input]),
  ).toEqual([
    ["1", "10:00 AM", "1"],
    ["2", "2:00 PM", "2"],
  ]);
  expect(question?.lines.join("\n")).toContain("Which time slot");
});

test("several questions at once are not answered from plain text", () => {
  const screen = [
    "────────────────────────────────────────────────────────",
    " ← ☐ Colour  ☐ Fruit  ✔ Submit →",
    "",
    " Which colour?",
    "",
    " ❯ 1. Red",
    "   2. Blue",
  ];
  expect(sessionCardQuestion(screen)?.several).toBe(true);
});

test("the signature changes when the question or its cursor does", () => {
  const base = sessionCardQuestion(TRUST)?.signature;
  expect(sessionCardQuestion([...TRUST])?.signature).toBe(base);
  const moved = TRUST.map((row) =>
    row.includes("No, exit")
      ? "   No, exit"
      : row.includes("Yes, I trust")
        ? " ❯ Yes, I trust this folder"
        : row,
  );
  expect(sessionCardQuestion(moved)?.signature).not.toBe(base);
  expect(sessionCardQuestion(NUMBERED)?.signature).not.toBe(base);
});

test("a numbered list in an answer is not a menu", () => {
  expect(
    sessionCardQuestion([
      "● Which do you want?",
      "  1. Rebase",
      "  2. Merge",
      "",
      "❯ ",
    ]),
  ).toBeNull();
});
