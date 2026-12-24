//! Personal build (`chris` branch): the session panel's cards. A Claude
//! session says what it is for and where it stands in a card of JSON,
//! written by running the `session-card` command or as a fenced
//! `session-card` block at the end of a message; the panel shows the newest
//! valid one. Everything here is model-written text: it is bounded, and the
//! browser renders it as text. The browser's types are in
//! `web/src/sessionCardTypes.ts`.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::js::{self, Obj, sv};
use crate::utils::text_from_content;

const PURPOSE: usize = 140;
const WAITING_ON: usize = 140;
const NEXT: usize = 140;
const DONE_ITEMS: usize = 3;
const DONE_ITEM: usize = 80;
const REPLIES: usize = 3;
const REPLY: usize = 160;
const STEP_LABEL: usize = 40;
const DIAGRAM: usize = 2000;
const DIAGRAM_CAPTION: usize = 80;
const EXCERPT: usize = 280;
const SESSION_TITLE: usize = 200;

const SCREEN_LINES: usize = 80;
const SCREEN_COLUMNS: usize = 400;

/// The diagram kinds beautiful-mermaid draws.
static DIAGRAM_KIND: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?:graph|flowchart|stateDiagram(?:-v2)?|sequenceDiagram|classDiagram|erDiagram|xychart(?:-beta)?)\b",
    )
    .unwrap()
});

static CARD_BLOCK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"```session-card[^\n]*\n([\s\S]*?)\n[ \t]*```").unwrap());

/// Controls, zero-width and bidirectional format characters.
fn is_unsafe(c: char) -> bool {
    matches!(
        c,
        '\u{0}'..='\u{1f}'
            | '\u{7f}'..='\u{9f}'
            | '\u{ad}'
            | '\u{200b}'..='\u{200f}'
            | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{2069}'
            | '\u{feff}'
    )
}

/// One line of bounded text: runs of white space fold, the excess is cut.
/// Control and invisible format characters never reach the page or, by a
/// suggested reply, a terminal: an escape there is a key press.
pub fn line(value: Option<&Value>, limit: usize) -> Option<String> {
    let text = js::str_of(value)?
        .split(|c| is_unsafe(c) || js::is_js_space(c))
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() {
        return None;
    }
    if js::len16(&text) <= limit {
        return Some(text);
    }
    Some(format!("{}…", js::trim_end(&js::head16(&text, limit - 1))))
}

/// A list of bounded lines: the empty and the excess are left out.
fn lines(value: Option<&Value>, limit: usize, most: usize) -> Option<Value> {
    let found: Vec<Value> = value?
        .as_array()?
        .iter()
        .filter_map(|item| line(Some(item), limit))
        .take(most)
        .map(Value::String)
        .collect();
    (!found.is_empty()).then_some(Value::Array(found))
}

fn steps(value: Option<&Value>) -> Option<Value> {
    let steps = js::rec(value)?;
    let whole = |key: &str| js::num(steps.get(key)).filter(|n| n.fract() == 0.0);
    let (current, total) = (whole("current")?, whole("total")?);
    if !(1.0..=99.0).contains(&total) || current < 0.0 || current > total {
        return None;
    }
    Some(Value::Object(obj! {
        "current" => current as i64,
        "total" => total as i64,
        "label" => line(steps.get("label"), STEP_LABEL).map(Value::String),
    }))
}

fn diagram(value: Option<&Value>) -> Option<String> {
    let source = js::trim(js::str_of(value)?);
    // A cut diagram does not draw, so one over the limit is dropped whole.
    if source.is_empty() || js::len16(source) > DIAGRAM {
        return None;
    }
    let first = source.split('\n').next().unwrap_or_default();
    DIAGRAM_KIND
        .is_match(js::trim(first))
        .then(|| source.to_owned())
}

/// The card a JSON value describes, or nothing without a purpose. A field
/// of the wrong shape is dropped and the rest kept; text over its limit is
/// cut.
pub fn card_from_json(value: &Value) -> Option<Obj> {
    let raw = value.as_object()?;
    let purpose = line(raw.get("purpose"), PURPOSE)?;
    let drawing = diagram(raw.get("diagram"));
    let caption = drawing
        .as_ref()
        .and_then(|_| line(raw.get("diagram_caption"), DIAGRAM_CAPTION));
    Some(obj! {
        "purpose" => purpose,
        "needs" => if sv(raw.get("needs")) == "you" { "you" } else { "nothing" },
        "waiting_on" => line(raw.get("waiting_on"), WAITING_ON).map(Value::String),
        "done" => lines(raw.get("done"), DONE_ITEM, DONE_ITEMS),
        "next" => line(raw.get("next"), NEXT).map(Value::String),
        "replies" => lines(raw.get("replies"), REPLY, REPLIES),
        "steps" => steps(raw.get("steps")),
        "diagram" => drawing.map(Value::String),
        "diagram_caption" => caption.map(Value::String),
    })
}

fn card_from_text(json: &str) -> Option<Obj> {
    card_from_json(&serde_json::from_str(json).ok()?)
}

/// The last valid card block in a message's text.
pub fn parse_card(text: &str) -> Option<Obj> {
    CARD_BLOCK
        .captures_iter(text)
        .filter_map(|block| card_from_text(&block[1]))
        .last()
}

/// The start of an answer, for a session that wrote no card.
pub fn answer_excerpt(text: &str) -> Option<String> {
    // The closing rule and spoken-briefing line say nothing new.
    static BRIEFING: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\n-{3,}\s*\n\s*🔊[\s\S]*$").unwrap());
    let body = CARD_BLOCK.replace_all(text, "");
    let body = BRIEFING
        .replace(&body, "")
        .replace(['#', '*', '`', '>'], "");
    line(Some(&Value::String(body)), EXCERPT)
}

/// The card a session wrote by running the `session-card` command: a shell
/// command shows as one folded line in the session's terminal, where a
/// block in its message takes many. The command does nothing with the card;
/// it is read here, from the call the transcript records.
pub fn card_from_command(command: &str) -> Option<Obj> {
    static CARD_COMMAND: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*session-card(?:\s|$)").unwrap());
    if !CARD_COMMAND.is_match(command) {
        return None;
    }
    card_from_text(command.get(command.find('{')?..=command.rfind('}')?)?)
}

/// The message content of a main-conversation record of type `kind`.
fn content<'a>(record: &'a Obj, kind: &str) -> Option<&'a Value> {
    if sv(record.get("type")) != kind || js::is_true(record.get("isSidechain")) {
        return None;
    }
    js::rec(record.get("message"))?.get("content")
}

/// The card of the last `session-card` command an answer ran.
fn command_card(content: &Value) -> Option<Obj> {
    content
        .as_array()?
        .iter()
        .filter(|part| part["type"] == "tool_use" && part["name"] == "Bash")
        .filter_map(|part| card_from_command(part["input"]["command"].as_str()?))
        .last()
}

/// A screen's text as bounded lines, the bottom ones kept.
pub fn screen_lines(text: &str) -> Vec<String> {
    let rows: Vec<&str> = text.split('\n').collect();
    rows[rows.len().saturating_sub(SCREEN_LINES)..]
        .iter()
        .map(|row| js::head16(row, SCREEN_COLUMNS))
        .collect()
}

/// What a transcript says of its session.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TranscriptCard {
    pub card: Option<Obj>,
    /// When the message holding the card was written.
    pub written_at: Option<String>,
    /// The start of the session's last answer.
    pub excerpt: Option<String>,
    /// The title Claude Code gave the session, as its terminal shows it.
    pub session_title: Option<String>,
}

/// A card that no longer waits on the user: its request and replies go.
pub fn settled_card(mut card: Obj) -> Obj {
    card.insert("needs".into(), "nothing".into());
    card.shift_remove("waiting_on");
    card.shift_remove("replies");
    card
}

/// Whether a record is something the user sent in the main conversation.
fn is_user_prompt(record: &Obj) -> bool {
    // A tool's result is a user record too; text_from_content leaves it out.
    !js::is_true(record.get("isMeta"))
        && content(record, "user")
            .is_some_and(|content| !js::trim(&text_from_content(Some(content))).is_empty())
}

fn session_title(records: &[Obj]) -> Option<String> {
    records
        .iter()
        .rev()
        .filter(|record| matches!(sv(record.get("type")), "custom-title" | "ai-title"))
        .find_map(|record| {
            let title = record
                .get("customTitle")
                .filter(|title| !title.is_null())
                .or_else(|| record.get("aiTitle"));
            line(title, SESSION_TITLE)
        })
}

/// The newest card in a Claude transcript's records (main conversation
/// only), the start of its last answer, and the session's title. A card
/// the user has answered since no longer waits on them: what it asked for
/// and the replies it suggested are left out.
pub fn card_from_records(records: &[Obj]) -> TranscriptCard {
    let mut found = TranscriptCard {
        session_title: session_title(records),
        ..Default::default()
    };
    let mut answered = false;
    let mut last_answer_seen = false;
    for record in records.iter().rev() {
        if is_user_prompt(record) {
            answered = true;
            continue;
        }
        let Some(content) = content(record, "assistant") else {
            continue;
        };
        let text = text_from_content(Some(content));
        if !text.is_empty() && !last_answer_seen {
            last_answer_seen = true;
            found.excerpt = answer_excerpt(&text);
        }
        let Some(card) = command_card(content).or_else(|| parse_card(&text)) else {
            continue;
        };
        found.card = Some(if answered { settled_card(card) } else { card });
        found.written_at = js::str_of(record.get("timestamp")).map(str::to_owned);
        break;
    }
    found
}

/// The complete JSON lines of a transcript's tail; a cut first line is
/// skipped, and so is a last one still being written.
pub fn tail_records(bytes: &[u8], cut_at_start: bool) -> Vec<Obj> {
    bytes
        .split(|&byte| byte == b'\n')
        .skip(usize::from(cut_at_start))
        .filter_map(|row| match serde_json::from_slice(row) {
            Ok(Value::Object(record)) => Some(record),
            _ => None,
        })
        .collect()
}

#[cfg(test)]
mod tests;
