import { type AgentPrompt, parseAgentPrompt, TAB_LINE } from "./agentPrompt";

// Personal build (`chris` branch): the question a waiting session shows,
// read from the plain text of its screen for the session panel's card.

export type SessionCardQuestion = {
  /** The question's own lines, without its choices. */
  lines: string[];
  /** The choices a tap can answer; "Type something" is left to the terminal. */
  options: AgentPrompt["options"];
  /** Confirms a several-answer question's picks. */
  submit?: string;
  /**
   * Several questions at once (AskUserQuestion's tabs). Which one shows is
   * drawn in colour only, so plain text cannot answer them.
   */
  several: boolean;
  /** Equal for two readings of the same question in the same state. */
  signature: string;
};

export function sessionCardQuestion(
  screen: readonly string[] | undefined,
): SessionCardQuestion | null {
  if (!screen?.length) return null;
  const prompt = parseAgentPrompt(screen);
  // A numbered list in the session's answer is not a menu: one has the
  // agent's cursor on a choice, or waits on Enter to confirm.
  if (
    !prompt.options.length ||
    !(prompt.confirm || prompt.options.some((option) => option.cursor))
  )
    return null;
  const several = screen.some((row) => TAB_LINE.test(row));
  const lines = prompt.lines.filter(
    (row) =>
      !TAB_LINE.test(row) &&
      prompt.options.every(
        (option) =>
          !row.includes(
            option.key ? `${option.key}. ${option.label}` : option.label,
          ),
      ),
  );
  const options = prompt.options.filter((option) => !option.freeText);
  return {
    lines,
    options,
    ...(prompt.submit ? { submit: prompt.submit } : {}),
    several,
    signature: JSON.stringify([
      lines,
      prompt.options.map((option) => [
        option.key,
        option.label,
        option.checked,
        option.cursor,
      ]),
    ]),
  };
}
