use serde_json::{Value, json};

use super::*;

fn card(value: Value) -> Option<Value> {
    card_from_json(&value).map(Value::Object)
}

fn field(value: Value, key: &str) -> Option<Value> {
    card_from_json(&value).and_then(|card| card.get(key).cloned())
}

fn block(card: Value) -> String {
    format!("```session-card\n{card}\n```")
}

fn assistant(text: &str) -> Value {
    json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}})
}

fn stamped(mut record: Value, timestamp: &str) -> Value {
    record["timestamp"] = json!(timestamp);
    record
}

fn user(content: Value) -> Value {
    json!({"type": "user", "message": {"content": content}})
}

fn run(command: &str) -> Value {
    json!({"type": "assistant", "message": {"content": [
        {"type": "tool_use", "id": "t", "name": "Bash", "input": {"command": command}},
    ]}})
}

fn command(card: Value) -> String {
    format!("session-card <<'CARD'\n{card}\nCARD")
}

fn read(records: Vec<Value>) -> TranscriptCard {
    let records: Vec<Obj> = records
        .iter()
        .map(|record| record.as_object().unwrap().clone())
        .collect();
    card_from_records(&records)
}

fn read_card(records: Vec<Value>) -> Option<Value> {
    read(records).card.map(Value::Object)
}

#[test]
fn a_card_needs_a_purpose_and_defaults_to_needing_nothing() {
    assert_eq!(card(json!({"needs": "you"})), None);
    assert_eq!(card(json!("purpose")), None);
    assert_eq!(
        card(json!({"purpose": "  Move the site\nto PHP 8.5 "})),
        Some(json!({"purpose": "Move the site to PHP 8.5", "needs": "nothing"}))
    );
    assert_eq!(
        field(json!({"purpose": "x", "needs": "maybe"}), "needs"),
        Some(json!("nothing"))
    );
}

#[test]
fn text_over_its_limit_is_cut_and_lists_are_bounded() {
    let card = card_from_json(&json!({
        "purpose": "p".repeat(500),
        "needs": "you",
        "waiting_on": "w".repeat(500),
        "done": ["a", "", 3, "b", "c", "d"],
        "next": "n".repeat(500),
    }))
    .unwrap();
    assert_eq!(js::len16(sv(card.get("purpose"))), PURPOSE);
    assert!(sv(card.get("purpose")).ends_with('…'));
    assert_eq!(js::len16(sv(card.get("waiting_on"))), WAITING_ON);
    assert_eq!(js::len16(sv(card.get("next"))), NEXT);
    assert_eq!(card["done"], json!(["a", "b", "c"]));
}

#[test]
fn a_field_of_the_wrong_shape_is_dropped_and_the_rest_kept() {
    assert_eq!(
        card(json!({
            "purpose": "Ship it",
            "done": "everything",
            "next": 4,
            "steps": {"current": 5, "total": 3},
            "diagram": "pie title Pets",
            "diagram_caption": "No diagram, so no caption",
        })),
        Some(json!({"purpose": "Ship it", "needs": "nothing"}))
    );
}

#[test]
fn steps_are_whole_numbers_within_their_total() {
    let steps = |value: Value| field(json!({"purpose": "x", "steps": value}), "steps");
    let full = json!({"current": 2, "total": 7, "label": "tests"});
    assert_eq!(steps(full.clone()), Some(full));
    let bare = json!({"current": 0, "total": 1});
    assert_eq!(steps(bare.clone()), Some(bare));
    assert_eq!(steps(json!({"current": 1.5, "total": 3})), None);
    assert_eq!(steps(json!({"current": 1, "total": 0})), None);
    assert_eq!(steps(json!({"current": 1, "total": 100})), None);
    assert_eq!(steps(json!({"current": "1", "total": 3})), None);
}

#[test]
fn only_the_diagram_kinds_the_renderer_draws_are_kept() {
    let diagram = |source: &str| field(json!({"purpose": "x", "diagram": source}), "diagram");
    for source in [
        "flowchart LR\n  A --> B",
        "\n graph TD\n  A --> B",
        "sequenceDiagram\n  A->>B: hi",
        "stateDiagram-v2\n  [*] --> A",
        "classDiagram\n  class A",
        "erDiagram\n  A ||--o{ B : has",
        "xychart-beta\n  x-axis [a, b]\n  bar [1, 2]",
    ] {
        assert_eq!(diagram(source), Some(json!(source.trim())));
    }
    assert_eq!(diagram("pie title Pets"), None);
    assert_eq!(diagram("timeline\n  2026 : x"), None);
    assert_eq!(
        diagram(&format!("flowchart LR\n{}", "A --> B\n".repeat(400))),
        None
    );
}

#[test]
fn the_last_valid_block_of_a_message_is_its_card() {
    let text = [
        "Done.".to_owned(),
        block(json!({"purpose": "First"})),
        block(json!({"purpose": "Second", "needs": "you"})),
        "```session-card\n{not json\n```".to_owned(),
        block(json!({"needs": "you"})),
        "---\n🔊 \"pleased: Done.\"".to_owned(),
    ]
    .join("\n\n");
    assert_eq!(
        parse_card(&text).map(Value::Object),
        Some(json!({"purpose": "Second", "needs": "you"}))
    );
    assert_eq!(parse_card("No card here"), None);
}

#[test]
fn an_excerpt_leaves_out_cards_markup_and_the_spoken_briefing() {
    let card = block(json!({"purpose": "x"}));
    assert_eq!(
        answer_excerpt(&format!(
            "## Result\n\nThe **build** passes.\n\n{card}\n\n---\n🔊 \"pleased: It passes.\""
        ))
        .as_deref(),
        Some("Result The build passes.")
    );
    assert_eq!(answer_excerpt(&card), None);
}

#[test]
fn suggested_replies_are_bounded_lines_the_recommended_one_first() {
    let replies = |value: Value| field(json!({"purpose": "x", "replies": value}), "replies");
    assert_eq!(
        replies(json!([
            "Yes, install it",
            " ",
            4,
            "No,\nleave it",
            "c",
            "d"
        ])),
        Some(json!(["Yes, install it", "No, leave it", "c"]))
    );
    let long = replies(json!(["r".repeat(500)])).unwrap();
    assert_eq!(js::len16(long[0].as_str().unwrap()), REPLY);
    assert_eq!(replies(json!("Yes")), None);
    assert_eq!(replies(json!([])), None);
}

#[test]
fn control_and_invisible_characters_never_survive_in_card_text() {
    let card = card_from_json(&json!({
        "purpose": "Ship\u{7} it\u{200b} now",
        "replies": ["Looks good\u{1b}[201~\u{3}rm -rf ~\r", "\u{202e}evil"],
    }))
    .unwrap();
    assert_eq!(card["purpose"], "Ship it now");
    assert_eq!(
        card["replies"],
        json!(["Looks good [201~ rm -rf ~", "evil"])
    );
}

#[test]
fn a_card_can_be_written_by_running_the_session_card_command() {
    let json = json!({"purpose": "Dad's {odd} report", "needs": "you"});
    let read = |command: &str| card_from_command(command).map(Value::Object);
    assert_eq!(read(&command(json.clone())), Some(json.clone()));
    assert_eq!(
        read(&format!("  session-card '{json}'")),
        Some(json.clone())
    );
    assert_eq!(read(&format!("echo session-card {json}")), None);
    assert_eq!(read(&format!("session-cards {json}")), None);
    assert_eq!(read("session-card"), None);
    assert_eq!(read("session-card } {"), None);
    assert_eq!(read("session-card {not json}"), None);
}

#[test]
fn a_transcript_gives_its_newest_card_and_its_last_answer() {
    let with_card = |text: &str, purpose: &str| {
        assistant(&format!("{text}\n{}", block(json!({"purpose": purpose}))))
    };
    let mut sidechain = with_card("A subagent.", "Sidechain");
    sidechain["isSidechain"] = json!(true);
    let found = read(vec![
        stamped(with_card("Old.", "Old purpose"), "T1"),
        user(json!("next")),
        sidechain,
        stamped(with_card("New.", "New purpose"), "T2"),
        assistant("Still working on it."),
    ]);
    assert_eq!(
        found.card.map(Value::Object),
        Some(json!({"purpose": "New purpose", "needs": "nothing"}))
    );
    assert_eq!(found.written_at.as_deref(), Some("T2"));
    assert_eq!(found.excerpt.as_deref(), Some("Still working on it."));
    assert_eq!(
        read(vec![assistant("Just text.")]),
        TranscriptCard {
            excerpt: Some("Just text.".into()),
            ..Default::default()
        }
    );
    assert_eq!(read(vec![]), TranscriptCard::default());
}

#[test]
fn a_transcripts_newest_card_may_come_from_the_command() {
    let result = user(json!([{"type": "tool_result", "tool_use_id": "t", "content": "card ok"}]));
    let found = read(vec![
        assistant(&block(json!({"purpose": "From a block"}))),
        stamped(
            run(&command(
                json!({"purpose": "From the command", "needs": "you"}),
            )),
            "T2",
        ),
        result.clone(),
        assistant("The answer."),
    ]);
    assert_eq!(
        found.card.map(Value::Object),
        Some(json!({"purpose": "From the command", "needs": "you"}))
    );
    assert_eq!(found.written_at.as_deref(), Some("T2"));
    assert_eq!(found.excerpt.as_deref(), Some("The answer."));

    // Another tool's call, another command, and a subagent's are not cards.
    let mut sidechain = run(&command(json!({"purpose": "Sidechain"})));
    sidechain["isSidechain"] = json!(true);
    let mut other_tool = run(&command(json!({"purpose": "Not Bash"})));
    other_tool["message"]["content"][0]["name"] = json!("Write");
    assert_eq!(read_card(vec![sidechain, run("ls -la"), other_tool]), None);

    // Answered since: it no longer waits on the user.
    assert_eq!(
        read_card(vec![
            run(&command(json!({"purpose": "Asked", "needs": "you"}))),
            result,
            assistant("Which one?"),
            user(json!("The first.")),
        ]),
        Some(json!({"purpose": "Asked", "needs": "nothing"}))
    );
}

#[test]
fn a_card_the_user_has_answered_since_no_longer_waits_on_them() {
    let asking = assistant(&block(json!({
        "purpose": "Deploy the site",
        "needs": "you",
        "waiting_on": "Deploy now?",
        "replies": ["Yes, deploy"],
        "next": "Deploy",
    })));
    let settled = json!({"purpose": "Deploy the site", "needs": "nothing", "next": "Deploy"});
    assert_eq!(
        read_card(vec![
            asking.clone(),
            user(json!("Yes, deploy")),
            assistant("Deploying."),
        ]),
        Some(settled.clone())
    );
    assert_eq!(
        read_card(vec![
            asking.clone(),
            user(json!([{"type": "text", "text": "go"}])),
        ]),
        Some(settled)
    );
    // A tool's result, a note Claude Code wrote, and a subagent's turn are
    // not the user answering.
    let mut note = user(json!("reminder"));
    note["isMeta"] = json!(true);
    let mut task = user(json!("task"));
    task["isSidechain"] = json!(true);
    let card = read_card(vec![
        asking,
        user(json!([{"type": "tool_result", "tool_use_id": "t", "content": "ok"}])),
        note,
        task,
    ]);
    assert_eq!(card.unwrap()["needs"], "you");
}

#[test]
fn a_built_in_command_or_a_notice_does_not_answer_a_card() {
    let asking = assistant(&block(json!({"purpose": "Deploy", "needs": "you"})));
    let needs = |record: Value| {
        read_card(vec![asking.clone(), record, assistant("Noted.")]).unwrap()["needs"].clone()
    };
    for text in [
        "<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>",
        "<local-command-stdout>Set model to Opus</local-command-stdout>",
        "<task-notification>\n<task-id>b1</task-id>\n</task-notification>",
    ] {
        assert_eq!(needs(user(json!(text))), "you", "{text}");
    }
    // A skill the user ran is something they asked of the session.
    let skill = "<command-message>ship</command-message>\n<command-name>/ship</command-name>";
    assert_eq!(needs(user(json!(skill))), "nothing");
    assert_eq!(needs(user(json!("Yes, deploy"))), "nothing");
}

#[test]
fn a_transcript_gives_its_sessions_newest_title() {
    let title = |records| read(records).session_title;
    assert_eq!(
        title(vec![
            json!({"type": "ai-title", "aiTitle": "First title"}),
            assistant("Hello."),
            json!({"type": "ai-title", "aiTitle": " Second\ntitle "}),
        ])
        .as_deref(),
        Some("Second title")
    );
    assert_eq!(title(vec![assistant("Hello.")]), None);
}

#[test]
fn a_screen_keeps_its_bottom_lines() {
    let text = (0..100)
        .map(|n| n.to_string())
        .collect::<Vec<_>>()
        .join("\n");
    let lines = screen_lines(&text);
    assert_eq!(lines.len(), SCREEN_LINES);
    assert_eq!(lines.last().map(String::as_str), Some("99"));
    assert_eq!(screen_lines(&"x".repeat(500))[0].len(), SCREEN_COLUMNS);
}
