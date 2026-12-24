//! Personal build (`chris` branch): one session card entry for each agent
//! pane (`agent_cards.get`), read by the end of its Claude transcript.

use std::collections::HashMap;
use std::io;
use std::sync::Mutex;

use futures_util::StreamExt;
use serde_json::{Value, json};

use crate::files::SessionFiles;
use crate::js::{self, Obj, sv};
use crate::resolver::{HerdrCall, ResolverContext, resolve_agent_session_info};
use crate::session::SessionFile;
use crate::session_card::{
    TranscriptCard, card_from_records, line, screen_lines, settled_card, tail_records,
};
use crate::utils::normalize_agent_name;

const TITLE_LIMIT: usize = 120;
const TAIL_BYTES: u64 = 1024 * 1024;
const DEEP_TAIL_BYTES: u64 = 8 * 1024 * 1024;
const TRANSCRIPT_CANDIDATES: usize = 12;
const TRANSCRIPT_LOOKUP_MS: f64 = 5_000.0;
const SCREEN_TIMEOUT_MS: u64 = 3_000;
/// Bounds the file work when many agents are open.
const PARALLEL_ENTRIES: usize = 4;
const MOST_KNOWN: usize = 500;

#[derive(Clone)]
struct Known {
    mtime_ms: f64,
    size: Option<f64>,
    value: TranscriptCard,
    /// The tail read did not reach the transcript's start.
    cut: bool,
    /// The deeper look found no card: a new one can only be in the tail.
    deep_looked: bool,
}

/// What is kept between calls: each transcript's card, and each folder's
/// newest transcripts for a few seconds (listing a folder of some hundred
/// transcripts on every call is wasted work).
#[derive(Default)]
pub struct SessionCards {
    known: Mutex<HashMap<String, Known>>,
    folders: Mutex<HashMap<String, (f64, Vec<SessionFile>)>>,
}

async fn read_tail(
    files: &dyn SessionFiles,
    path: &str,
    bytes: u64,
) -> io::Result<(TranscriptCard, bool)> {
    let tail = files.read_tail(path, bytes).await?;
    let cut = tail.len() as u64 >= bytes;
    // Megabytes of JSON: off the runtime's workers.
    let value = tokio::task::spawn_blocking(move || card_from_records(&tail_records(&tail, cut)))
        .await
        .map_err(io::Error::other)?;
    Ok((value, cut))
}

impl SessionCards {
    /// A transcript's card, read by its tail, so a long session costs no
    /// more than a short one. It is read again only when it changed, and a
    /// session's last card stays when later output pushed it out of reach.
    /// `shallow` reads the tail only: enough to tell which session a
    /// transcript belongs to, without the deeper look for a card.
    async fn read(
        &self,
        files: &dyn SessionFiles,
        file: &SessionFile,
        shallow: bool,
    ) -> io::Result<TranscriptCard> {
        let cached = self.known.lock().unwrap().get(&file.path).cloned();
        let fresh = cached
            .as_ref()
            .filter(|known| known.mtime_ms == file.mtime_ms && known.size == file.size);
        let (mut value, cut) = match fresh {
            Some(known) => (known.value.clone(), known.cut),
            None => read_tail(files, &file.path, TAIL_BYTES).await?,
        };
        let last = cached.as_ref().filter(|known| known.value.card.is_some());
        let mut deep_looked = cached.as_ref().is_some_and(|known| known.deep_looked);
        // A session with no card in its tail gets one deeper look, once: a
        // card written after it lands in the tail, and one shown before is
        // kept below.
        let deepen = !shallow && value.card.is_none() && cut && !deep_looked && last.is_none();
        if fresh.is_some() && !deepen {
            return Ok(value);
        }
        if deepen {
            let (deep, _) = read_tail(files, &file.path, DEEP_TAIL_BYTES).await?;
            value = TranscriptCard {
                excerpt: value.excerpt.or(deep.excerpt),
                session_title: value.session_title.or(deep.session_title),
                ..deep
            };
            deep_looked = value.card.is_none();
        }
        if value.card.is_none()
            && let Some(last) = last
        {
            // A megabyte of later output without a card: what it asked is past.
            value.card = last.value.card.clone().map(settled_card);
            value.written_at = last.value.written_at.clone();
        }
        let mut known = self.known.lock().unwrap();
        if known.len() > MOST_KNOWN {
            known.clear();
        }
        known.insert(
            file.path.clone(),
            Known {
                mtime_ms: file.mtime_ms,
                size: file.size,
                value: value.clone(),
                cut,
                deep_looked,
            },
        );
        Ok(value)
    }

    /// A directory's most recently written transcripts, newest first.
    async fn recent_transcripts(
        &self,
        files: &dyn SessionFiles,
        cwd: &str,
        now: f64,
    ) -> io::Result<Vec<SessionFile>> {
        if let Some((at, found)) = self.folders.lock().unwrap().get(cwd)
            && now - at < TRANSCRIPT_LOOKUP_MS
        {
            return Ok(found.clone());
        }
        let mut found = files.list_claude_sessions_for_cwd(cwd).await?;
        found.sort_by(|a, b| b.mtime_ms.total_cmp(&a.mtime_ms));
        found.truncate(TRANSCRIPT_CANDIDATES);
        let mut folders = self.folders.lock().unwrap();
        if folders.len() > MOST_KNOWN {
            folders.clear();
        }
        folders.insert(cwd.to_owned(), (now, found.clone()));
        Ok(found)
    }
}

/// Whether a transcript's title is the one a pane's terminal shows. A long
/// title is cut on the pane's side, ending in an ellipsis.
fn same_session_title(transcript: Option<&str>, pane: Option<&str>) -> bool {
    let (Some(transcript), Some(pane)) = (transcript, pane) else {
        return false;
    };
    let fold = |title: &str| {
        js::trim(&js::collapse_space(title, " "))
            .to_lowercase()
            .to_owned()
    };
    let (a, b) = (fold(transcript), fold(pane));
    if a.is_empty() || b.is_empty() {
        return false;
    }
    if a == b {
        return true;
    }
    b.strip_suffix('…')
        .or_else(|| b.strip_suffix("..."))
        .map(js::trim_end)
        .is_some_and(|cut| js::len16(cut) >= 12 && a.starts_with(cut))
}

/// The connection a list is made for.
pub struct CardSources<'a> {
    pub herdr: &'a dyn HerdrCall,
    pub files: &'a dyn SessionFiles,
    pub resolver: &'a ResolverContext,
    pub now: f64,
}

/// The lines on a waiting session's screen, where its question is; none
/// when it cannot be read: the card says the session waits, without choices.
async fn read_screen(herdr: &dyn HerdrCall, pane: &str) -> Option<Vec<String>> {
    let params = json!({
        "pane_id": pane,
        "source": "visible",
        "format": "text",
        "strip_ansi": true,
    });
    let result = herdr
        .call("pane.read", params, Some(SCREEN_TIMEOUT_MS))
        .await
        .ok()?;
    let read = js::rec(result.get("read"))?;
    (sv(read.get("pane_id")) == pane)
        .then(|| js::str_of(read.get("text")).map(screen_lines))
        .flatten()
}

/// A Claude pane's card. Herdr names the pane's transcript when its Claude
/// integration is installed. Without it, the pane gets the transcript in
/// its folder whose session title is the one its terminal shows: another
/// session of that folder (a second pane, a scheduled run) has another
/// title, and a pane whose title matches none gets no card.
async fn transcript_card(
    cards: &SessionCards,
    sources: &CardSources<'_>,
    agent: &Obj,
    pane: &str,
    title: Option<&str>,
) -> io::Result<TranscriptCard> {
    let files = sources.files;
    let resolved = resolve_agent_session_info(
        &json!({ "pane_id": pane }),
        Some(agent),
        files,
        sources.resolver,
    )
    .await?;
    if let Some(file) = &resolved.file {
        return cards.read(files, file, false).await;
    }
    let cwd = js::non_empty(agent.get("foreground_cwd")).or(js::non_empty(agent.get("cwd")));
    if sv(resolved.value.get("status")) == "missing_session"
        && title.is_some()
        && let Some(cwd) = cwd
    {
        for candidate in cards.recent_transcripts(files, cwd, sources.now).await? {
            let peek = cards.read(files, &candidate, true).await?;
            if same_session_title(peek.session_title.as_deref(), title) {
                return cards.read(files, &candidate, false).await;
            }
        }
    }
    Ok(TranscriptCard::default())
}

async fn entry(cards: &SessionCards, sources: &CardSources<'_>, agent: &Obj, pane: &str) -> Value {
    let title = line(
        agent
            .get("terminal_title_stripped")
            .filter(|title| !title.is_null())
            .or_else(|| agent.get("terminal_title")),
        TITLE_LIMIT,
    );
    let screen = if sv(agent.get("agent_status")) == "blocked" {
        read_screen(sources.herdr, pane).await
    } else {
        None
    };
    let claude = normalize_agent_name(sv(agent.get("agent"))) == "claude";
    let found = if claude && !sources.files.remote() {
        // Missing or unreadable: the title stands in.
        transcript_card(cards, sources, agent, pane, title.as_deref())
            .await
            .unwrap_or_default()
    } else {
        TranscriptCard::default()
    };
    // The session's title stays here; the pane's own goes with the entry.
    Value::Object(obj! {
        "pane_id" => pane,
        "title" => title.map(Value::String),
        "screen" => screen.map(Value::from),
        "card" => found.card.map(Value::Object),
        "written_at" => found.written_at.map(Value::String),
        "excerpt" => found.excerpt.map(Value::String),
    })
}

/// A card entry for every agent Herdr knows, or with `pane_id` that pane's
/// alone: what the panel asks for while it watches one waiting session's
/// screen. Cards come from Claude transcripts on this host; any other
/// agent, and every agent of a remote connection, gets its title only. A
/// session Herdr calls blocked also gets its screen, where its question is.
/// One unreadable session never hides the rest.
pub async fn list_session_cards(
    cards: &SessionCards,
    sources: &CardSources<'_>,
    params: &Value,
) -> Result<Value, String> {
    let only = js::str_of(params.get("pane_id"));
    let listed = sources.herdr.call("agent.list", json!({}), None).await?;
    let mut entries = Vec::new();
    for agent in listed["agents"].as_array().into_iter().flatten() {
        let Some(agent) = agent.as_object() else {
            continue;
        };
        let Some(pane) = js::str_of(agent.get("pane_id")) else {
            continue;
        };
        if only.is_none_or(|only| only == pane) {
            entries.push(entry(cards, sources, agent, pane));
        }
    }
    let cards: Vec<Value> = futures_util::stream::iter(entries)
        .buffered(PARALLEL_ENTRIES)
        .collect()
        .await;
    Ok(json!({ "cards": cards }))
}

#[cfg(test)]
mod tests;
