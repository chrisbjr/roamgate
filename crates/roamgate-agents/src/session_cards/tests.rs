//! The lister against real transcripts in a temporary home.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::*;
use crate::files::{AgentEnv, BoxFut, LocalSessionFiles, local_stat};

struct Herdr {
    agents: Vec<Value>,
    screen: Result<String, String>,
    screens_read: Mutex<usize>,
}

impl HerdrCall for Herdr {
    fn call(
        &self,
        method: &str,
        params: Value,
        _: Option<u64>,
    ) -> BoxFut<'_, Result<Value, String>> {
        let answer = match method {
            "agent.list" => Ok(json!({ "agents": self.agents })),
            "pane.read" => {
                *self.screens_read.lock().unwrap() += 1;
                self.screen
                    .clone()
                    .map(|text| json!({"read": {"pane_id": params["pane_id"], "text": text}}))
            }
            other => Err(format!("unexpected {other}")),
        };
        Box::pin(async move { answer })
    }
}

struct Host {
    home: tempfile::TempDir,
    files: LocalSessionFiles,
    resolver: ResolverContext,
    cards: SessionCards,
}

impl Host {
    fn new() -> Self {
        let home = tempfile::tempdir().unwrap();
        let env = AgentEnv {
            home: home.path().to_owned(),
            ..Default::default()
        };
        Self {
            files: LocalSessionFiles { env: env.clone() },
            resolver: ResolverContext::new(env),
            cards: SessionCards::default(),
            home,
        }
    }

    /// Writes transcript number `n` of a folder, `n` seconds after another.
    fn transcript(&self, cwd: &str, n: u64, lines: &[Value]) -> PathBuf {
        let folder = self
            .home
            .path()
            .join(".claude/projects")
            .join(crate::registry::claude_project_dir_name(cwd));
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join(format!("00000000-0000-0000-0000-{n:012}.jsonl"));
        write(&path, n, lines);
        path
    }

    async fn list_at(&self, herdr: &Herdr, params: Value, now: f64) -> Vec<Value> {
        let sources = CardSources {
            herdr,
            files: &self.files,
            resolver: &self.resolver,
            now,
        };
        let listed = list_session_cards(&self.cards, &sources, &params)
            .await
            .unwrap();
        listed["cards"].as_array().unwrap().clone()
    }

    async fn list(&self, herdr: &Herdr) -> Vec<Value> {
        self.list_at(herdr, json!({}), 0.0).await
    }

    async fn read(&self, path: &Path, shallow: bool) -> TranscriptCard {
        let file = local_stat(path.to_str().unwrap()).unwrap();
        self.cards.read(&self.files, &file, shallow).await.unwrap()
    }
}

fn write(path: &Path, seconds: u64, lines: &[Value]) {
    let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
    fs::write(path, text).unwrap();
    fs::File::open(path)
        .unwrap()
        .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(1_000 + seconds))
        .unwrap();
}

fn herdr(agents: Vec<Value>) -> Herdr {
    Herdr {
        agents,
        screen: Ok(String::new()),
        screens_read: Mutex::default(),
    }
}

fn agent(pane: &str, extra: Value) -> Value {
    let mut agent = json!({
        "pane_id": pane,
        "agent": "claude",
        "agent_status": "idle",
        "cwd": format!("/work/{pane}"),
        "terminal_title_stripped": format!("  Title of\n{pane} "),
    });
    for (key, value) in extra.as_object().unwrap() {
        agent[key] = value.clone();
    }
    agent
}

fn title(title: &str) -> Value {
    json!({"type": "ai-title", "aiTitle": title})
}

fn text(text: &str) -> Value {
    json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}})
}

fn card(purpose: &str, needs: &str) -> Value {
    let card = json!({"purpose": purpose, "needs": needs, "waiting_on": "Go?"});
    text(&format!("Hi.\n```session-card\n{card}\n```"))
}

/// A record larger than `bytes`.
fn filler(bytes: u64) -> Value {
    json!({"type": "progress", "data": "x".repeat(bytes as usize)})
}

fn purpose(card: &TranscriptCard) -> Option<&str> {
    js::str_of(card.card.as_ref()?.get("purpose"))
}

#[tokio::test]
async fn every_agent_gets_an_entry_with_its_title_in_herdrs_order() {
    let host = Host::new();
    let agents = vec![
        agent("a", json!({})),
        json!({"agent": "claude"}),
        agent(
            "b",
            json!({"agent": "codex", "terminal_title_stripped": ""}),
        ),
    ];
    assert_eq!(
        host.list(&herdr(agents)).await,
        [
            json!({"pane_id": "a", "title": "Title of a"}),
            json!({"pane_id": "b"}),
        ]
    );
}

#[tokio::test]
async fn a_pane_gets_the_transcript_of_its_folder_that_carries_its_title() {
    let host = Host::new();
    for (n, name) in ["Title of b", "Title of c", "Scheduled run"]
        .iter()
        .enumerate()
    {
        let lines = [card(&format!("Card of {name}"), "nothing"), title(name)];
        host.transcript("/work/shared", n as u64, &lines);
    }
    let shared =
        |pane, agent_name| agent(pane, json!({"cwd": "/work/shared", "agent": agent_name}));
    let cards = host
        .list(&herdr(vec![
            shared("b", "claude"),
            shared("c", "claude"),
            shared("d", "codex"),
            shared("e", "claude"),
            agent(
                "f",
                json!({"cwd": "/work/shared", "terminal_title_stripped": ""}),
            ),
        ]))
        .await;
    assert_eq!(cards[0]["card"]["purpose"], "Card of Title of b");
    assert_eq!(cards[1]["card"]["purpose"], "Card of Title of c");
    // Another agent, and a pane whose title no transcript carries: no card.
    assert_eq!(cards[2], json!({"pane_id": "d", "title": "Title of d"}));
    assert_eq!(cards[3], json!({"pane_id": "e", "title": "Title of e"}));
    assert_eq!(cards[4], json!({"pane_id": "f"}));
    // The session's title never leaves with the entry.
    assert!(cards[0].get("session_title").is_none());
}

#[tokio::test]
async fn a_pane_whose_session_herdr_names_gets_that_transcript() {
    let host = Host::new();
    let path = host.transcript("/work/a", 1, &[card("Named", "you")]);
    host.transcript("/work/a", 2, &[card("Other", "you"), title("Title of a")]);
    let id = path.file_stem().unwrap().to_str().unwrap();
    let named = agent(
        "a",
        json!({"agent_session": {"source": "herdr", "agent": "claude", "kind": "id", "value": id}}),
    );
    let cards = host.list(&herdr(vec![named])).await;
    assert_eq!(cards[0]["card"]["purpose"], "Named");
}

#[tokio::test]
async fn a_blocked_sessions_screen_comes_with_its_entry() {
    let host = Host::new();
    let agents = vec![
        agent("a", json!({"agent_status": "blocked"})),
        agent("b", json!({})),
    ];
    let mut herdr = herdr(agents);
    herdr.screen = Ok("Trust this folder?\n ❯ No\n   Yes".into());
    let cards = host.list(&herdr).await;
    assert_eq!(
        cards[0]["screen"],
        json!(["Trust this folder?", " ❯ No", "   Yes"])
    );
    assert!(cards[1].get("screen").is_none());
    assert_eq!(*herdr.screens_read.lock().unwrap(), 1);

    herdr.screen = Err("no pane.read".into());
    let cards = host.list(&herdr).await;
    assert_eq!(cards[0], json!({"pane_id": "a", "title": "Title of a"}));
}

#[tokio::test]
async fn one_panes_entry_can_be_asked_for_alone() {
    let host = Host::new();
    let herdr = herdr(vec![agent("a", json!({})), agent("b", json!({}))]);
    assert_eq!(
        host.list_at(&herdr, json!({"pane_id": "b"}), 0.0).await,
        [json!({"pane_id": "b", "title": "Title of b"})]
    );
    assert!(
        host.list_at(&herdr, json!({"pane_id": "gone"}), 0.0)
            .await
            .is_empty()
    );
}

#[tokio::test]
async fn a_folder_is_listed_again_only_after_a_few_seconds() {
    let host = Host::new();
    let herdr = herdr(vec![agent("a", json!({}))]);
    let has_card = async |now| {
        host.list_at(&herdr, json!({}), now).await[0]
            .get("card")
            .is_some()
    };
    assert!(!has_card(0.0).await);
    host.transcript("/work/a", 1, &[card("New", "nothing"), title("Title of a")]);
    assert!(!has_card(4_000.0).await);
    assert!(has_card(6_000.0).await);
}

#[tokio::test]
async fn the_newest_transcripts_come_first_and_are_bounded() {
    let host = Host::new();
    for n in 0..15 {
        host.transcript("/work/a", n, &[text("Hi.")]);
    }
    let found = host
        .cards
        .recent_transcripts(&host.files, "/work/a", 0.0)
        .await
        .unwrap();
    assert_eq!(found.len(), TRANSCRIPT_CANDIDATES);
    assert!(found[0].path.ends_with("14.jsonl"));
    assert!(found.is_sorted_by(|a, b| a.mtime_ms > b.mtime_ms));
}

#[tokio::test]
async fn a_card_beyond_the_tail_is_found_once_and_kept_settled() {
    let host = Host::new();
    let deep = [
        card("Deep", "you"),
        filler(TAIL_BYTES),
        text("Recent."),
        title("Mine"),
    ];
    let path = host.transcript("/work/a", 1, &deep);
    // A shallow read tells whose transcript it is and looks no deeper.
    let peek = host.read(&path, true).await;
    assert_eq!(peek.session_title.as_deref(), Some("Mine"));
    assert_eq!(peek.card, None);
    let full = host.read(&path, false).await;
    assert_eq!(purpose(&full), Some("Deep"));
    assert_eq!(full.excerpt.as_deref(), Some("Recent."));
    assert_eq!(sv(full.card.as_ref().unwrap().get("needs")), "you");

    // Pushed out of reach by later output: kept, no longer asking.
    write(
        &path,
        2,
        &[card("Deep", "you"), filler(TAIL_BYTES), text("More.")],
    );
    let later = host.read(&path, false).await;
    assert_eq!(
        later.card.map(Value::Object),
        Some(json!({"purpose": "Deep", "needs": "nothing"}))
    );
    assert_eq!(later.excerpt.as_deref(), Some("More."));
}

#[tokio::test]
async fn an_unchanged_transcript_is_not_read_again() {
    let host = Host::new();
    let path = host.transcript("/work/a", 1, &[card("Kept", "nothing")]);
    let file = local_stat(path.to_str().unwrap()).unwrap();
    let read = async || host.cards.read(&host.files, &file, false).await.unwrap();
    assert_eq!(purpose(&read().await), Some("Kept"));
    fs::remove_file(&path).unwrap();
    assert_eq!(purpose(&read().await), Some("Kept"));
}

#[tokio::test]
async fn the_deeper_look_is_not_repeated_for_a_session_that_has_no_card() {
    let host = Host::new();
    let path = host.transcript("/work/a", 1, &[filler(TAIL_BYTES), text("No card.")]);
    assert_eq!(host.read(&path, false).await.card, None);
    // Were it looked at deeply again, this card would be found.
    let lines = [card("Deep", "you"), filler(TAIL_BYTES), text("No card.")];
    write(&path, 2, &lines);
    assert_eq!(host.read(&path, false).await.card, None);
}

#[test]
fn titles_match_whatever_their_case_and_spacing_and_when_cut_short() {
    let same = |a, b| same_session_title(Some(a), Some(b));
    assert!(same("Fix the  Login page", "fix the login page"));
    assert!(same(
        "Prioritizing document submissions after meetings",
        "Prioritizing document submi…"
    ));
    assert!(!same("Fix the login page", "Fix the logout page"));
    // Too short a stub says nothing about which session it is.
    assert!(!same("Fix the login page", "Fix…"));
    assert!(!same_session_title(None, Some("Fix the login page")));
    assert!(!same_session_title(Some("Fix the login page"), None));
}
